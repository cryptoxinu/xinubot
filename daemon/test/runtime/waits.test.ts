import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { LONGEST_MS } from '../../src/engine/freeze.ts';
import { until } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { type LoopTest, calls, loopLab, says } from '../support/loop-lab.ts';
import type { Seen } from '../support/scripted-provider/script.ts';
import { type FakeTool, fakeTool, words } from '../support/tool-start.ts';

const OPS = ['read', 'keep', 'send'] as const;
const reasonOf = (x: LoopTest, run: string): unknown =>
  x.events('run.state').findLast((e) => e['runId'] === run)?.['reason'];
const actions = (x: LoopTest) =>
  x.store.readTx((r) => r.prepare('SELECT id, state FROM actions ORDER BY id').all([]));
const newest = (x: LoopTest): string => String(actions(x).at(-1)?.['id']);
const results = (s: Seen | undefined): string[] =>
  (s?.blocks ?? []).filter((b) => b.type === 'tool_result').map((b) => b.body);

interface Waiting {
  x: LoopTest;
  tool: FakeTool;
  thread: string;
  run: string;
}
/** A run whose one call waits for the owner. */
async function waiting(t: TestContext, op: string): Promise<Waiting> {
  const tool = fakeTool('desk', {
    read: {},
    keep: { effect: 'internal_write' },
    send: { effect: 'external_effect' },
  });
  const x = await loopLab(t, [calls({ name: 'desk', args: { op, text: 'hello' } })], { tools: [tool] });
  const thread = x.thread();
  const run = await x.ask(thread, 'do it');
  const { state, needs } = x.run(run);
  assert.deepEqual([state, needs], ['needs_owner', 'approval'], x.f.lines.slice(-6).join(''));
  assert.equal(x.cards('approval').length, 1);
  assert.equal(tool.ran.length, 0);
  return { x, tool, thread, run };
}
const goesOn = async ({ x, run }: Waiting): Promise<void> => {
  await until('it goes on', () => x.run(run).state === 'succeeded');
  await x.settled(run);
  x.script.check();
};
const refuse = ({ x }: Waiting): void => {
  const id = newest(x);
  x.tx((tx) => x.e.states.refuse(tx, id, 'no', null));
  x.e.signals.decided(id);
};

/** How a wait ends, whether the tool runs, and what the model reads. */
const ENDINGS: [string, (w: Waiting) => unknown, boolean, RegExp][] = [
  ['approved', ({ x }) => x.approve(newest(x)), true, /did it/],
  ['refused', refuse, false, /refused|said no|not allowed/i],
  ['expired', ({ x }) => x.clock.jump(LONGEST_MS + 1), false, /expired|time/i],
  [
    'approved after a restart',
    async ({ x }) => {
      await x.crash();
      x.approve(newest(x));
    },
    true,
    /did it/,
  ],
  [
    'approved while the daemon is down',
    async ({ x }) => {
      x.e.queue.close();
      x.approve(newest(x));
      await x.crash();
    },
    true,
    /did it/,
  ],
];
for (const op of OPS)
  for (const [how, end, runs, reads] of ENDINGS)
    test(`approval.park_and_resume: ${op}, ${how}: one result, and the tool ran ${runs ? 'once' : 'never'}`, async (t) => {
      const w = await waiting(t, op);
      const { x, tool, thread } = w;
      x.script.add(says('that is that'));
      await end(w);
      await goesOn(w);
      assert.equal(tool.ran.length, runs ? 1 : 0);
      assert.equal(actions(x).length, 1);
      assert.equal(x.script.seen.length, 2);
      const got = results(x.script.seen[1]);
      assert.equal(got.length, 1);
      assert.match(got[0] ?? '', reads);
      assert.deepEqual(
        x.messages(thread).map((m) => m.text),
        ['do it', 'that is that'],
      );
      assert.equal(x.cards('approval').length, 1);
    });

test('approval.park_and_resume: a message of the owner is answered while the call goes on waiting, and its end is told once', async (t) => {
  for (const op of OPS) {
    const w = await waiting(t, op);
    const { x, tool, thread, run } = w;
    x.script.add(says('it still waits for you'));
    x.say(thread, 'how is it?');
    await until('it answers', () => x.messages(thread).at(-1)?.text === 'it still waits for you');
    await x.settled(run);
    assert.equal(x.run(run).state, 'needs_owner', 'the call is still open');
    assert.equal(tool.ran.length, 0);
    assert.match(results(x.script.seen[1])[0] ?? '', /still waiting/);
    // A restart in between changes nothing.
    await x.crash();
    x.script.add(says('now it is done'));
    x.approve(newest(x));
    await goesOn(w);
    assert.equal(tool.ran.length, 1);
    const last = x.script.seen.at(-1);
    assert.equal(results(last).length, 1, 'each call has one result');
    assert.equal(last?.blocks.filter((b) => b.text?.includes('did it') === true).length, 1);
    // The next run does not hear of it again.
    x.script.add(says('you are welcome'));
    await x.ask(thread, 'thanks');
    x.script.check();
    assert.equal(x.script.seen.at(-1)?.blocks.filter((b) => b.text?.includes('did it') === true).length, 1);
    assert.equal(tool.ran.length, 1);
  }
});

test('approval.park_and_resume: calls before the one that waits are finished, and later ones say that they did not start', async (t) => {
  const tool = fakeTool('desk', { read: {}, send: { effect: 'external_effect' } });
  const call = (op: string, n: number) => ({ name: 'desk', args: { op, n } });
  const x = await loopLab(t, [calls(call('read', 1), call('send', 2), call('read', 3), call('send', 4))], {
    tools: [tool],
  });
  x.policy.allow('desk.read');
  const thread = x.thread();
  const run = await x.ask(thread, 'all of it');
  assert.equal(x.run(run).state, 'needs_owner');
  x.script.add(says('done'));
  x.approve(newest(x));
  await goesOn({ x, tool, thread, run });
  assert.deepEqual(
    tool.ran.map((r) => (r.args as { n?: number }).n),
    [1, 2],
  );
  const got = results(x.script.seen[1]);
  assert.equal(got.length, 4);
  assert.ok(/did it/.test(got[0] ?? '') && /did it/.test(got[1] ?? ''));
  for (const late of got.slice(2)) assert.match(late, /not started/);
});

test('approval.park_and_resume: a call that never started is none of the equal calls that end a run', async (t) => {
  const tool = fakeTool('desk', { ask: { effect: 'external_effect' }, send: { effect: 'external_effect' } });
  const send = { name: 'desk', args: { op: 'send', text: 'hello' } };
  const ask = (n: number) => ({ name: 'desk', args: { op: 'ask', n } });
  const x = await loopLab(t, [calls(ask(1), send, send, send)], { tools: [tool] });
  x.policy.allow('desk.send');
  const thread = x.thread();
  const run = await x.ask(thread, 'both, please');
  x.script.add(calls(send), says('done'));
  x.approve(newest(x));
  await goesOn({ x, tool, thread, run });
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  assert.deepEqual(
    tool.ran.map((r) => r.op),
    ['ask', 'send'],
  );
});

test('executor.effects: an answer that turned stricter before the dispatch asks once, and nothing goes before the signature', async (t) => {
  const tool = fakeTool('desk', { send: { effect: 'external_effect' } });
  const x = await loopLab(t, [calls({ name: 'desk', args: { op: 'send' } })], { tools: [tool] });
  x.policy.allow('desk.send');
  x.gate.second = () => decision('ask');
  const thread = x.thread();
  const run = await x.ask(thread, 'send it');
  assert.equal(x.run(run).state, 'needs_owner', x.f.lines.slice(-6).join(''));
  assert.equal(tool.ran.length, 0);
  assert.deepEqual(actions(x).filter((a) => a['state'] === 'proposed').length, 1);
  assert.equal(x.cards('approval').length, 1);
  x.script.add(says('sent'));
  x.approve(newest(x));
  await goesOn({ x, tool, thread, run });
  assert.equal(tool.ran.length, 1);
  assert.equal(results(x.script.seen.at(-1)).length, 1);
});

test('limit.park_or_stop: a run of the owner waits for a higher limit and goes on; one that nobody watches ends', async (t) => {
  const read = calls({ name: 'desk', args: { op: 'read' } });
  const tool = fakeTool('desk', { read: {} });
  const x = await loopLab(t, [], { tools: [tool] });
  x.policy.allow('desk.read');
  x.limit('run', 0.000_001);
  const thread = x.thread();
  const run = await x.ask(thread, 'look');
  assert.deepEqual(
    [x.run(run).state, x.run(run).needs],
    ['needs_owner', 'limit'],
    x.f.lines.slice(-6).join(''),
  );
  assert.equal(x.script.seen.length, 0);
  x.script.add(read, says('seen'));
  x.limit(`run:${run}`, 100);
  await goesOn({ x, tool, thread, run });
  const last = x.script.seen.at(-1);
  assert.equal(last?.blocks.filter((b) => b.text === 'look').length, 1, 'the message is read once');
  assert.equal(x.messages(thread).at(-1)?.text, 'seen');

  // In the middle of a run: the calls that were made are not made again.
  x.limit('run', 100);
  x.script.add(read);
  const real = x.policy.evaluate.bind(x.policy);
  x.policy.evaluate = (p) => {
    x.limit('day', 0.000_001);
    return real(p);
  };
  const ran = tool.ran.length;
  const second = await x.ask(thread, 'look again');
  assert.deepEqual([x.run(second).state, x.run(second).needs], ['needs_owner', 'limit']);
  x.script.add(says('seen again'));
  x.limit('day', 100);
  await goesOn({ x, tool, thread, run: second });
  assert.equal(tool.ran.length, ran + 1);

  x.limit('run', 0.000_001);
  const before = x.messages(thread).length;
  const alone = await x.unattended(thread, 'Look at the news.');
  assert.equal(x.run(alone).state, 'out_of_budget', String(reasonOf(x, alone)));
  // Only its task was written down.
  assert.equal(x.messages(thread).length, before + 1);
});

test('limit.park_or_stop: a tool that waits for room under a limit is told of it, and the run goes on once', async (t) => {
  for (const own of [true, false]) {
    const wait = { needs: 'limit', expiresAt: 9e12 } as const;
    const tool = fakeTool('desk', { keep: { effect: 'internal_write', does: () => words('', { wait }) } });
    if (own) tool.resume = (_op, _args, _ctx, end) => Promise.resolve(words(`kept after ${end.by}`));
    const x = await loopLab(t, [calls({ name: 'desk', args: { op: 'keep' } }), says('done')], {
      tools: [tool],
    });
    x.policy.allow('desk.keep');
    const run = await x.ask(x.thread(), 'keep it');
    await until('it ends', () => !['needs_owner', 'running', 'queued'].includes(x.run(run).state));
    assert.equal(x.run(run).state, 'succeeded', String(reasonOf(x, run)));
    assert.match(results(x.script.seen[1])[0] ?? '', own ? /kept after limit/ : /the wait has ended: limit/);
    assert.equal(tool.ran.length, 1);
  }
});
