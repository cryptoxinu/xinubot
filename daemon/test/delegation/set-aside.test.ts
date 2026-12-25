import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Board } from '../../src/bots/delegation/board.ts';
import { epochChanged } from '../../src/engine/module.ts';
import type { Run } from '../../src/engine/types.ts';
import { type DelegationTest, delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { signed, soon } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const MINUTE = 60_000;
const fails: Turn = { events: [{ error: { code: 'invalid_argument' } }] };
const post = (text: string) => calls({ name: 'board', args: { op: 'write', text } });

/** The end of such a run throws in the board: `once`, or until `heals`. */
function breaksAt(t: TestContext, which: (run: Run) => boolean, once: boolean): { heals: () => void } {
  const ended = Object.getOwnPropertyDescriptor(Board.prototype, 'ended')?.value as Board['ended'];
  let left = once ? 1 : Number.POSITIVE_INFINITY;
  const mock = t.mock.method(Board.prototype, 'ended', function (this: Board, tx, run) {
    if (which(run) && left-- > 0) throw new Error('on purpose');
    ended.call(this, tx, run);
  } satisfies Board['ended']);
  return {
    heals: () => {
      mock.mock.restore();
    },
  };
}
const isTask = (run: Run): boolean => run.link === 'handoff';

/** Whoever may post without a question, as after "Always". */
async function lab(t: TestContext): Promise<DelegationTest> {
  const x = await delegationLab(t);
  x.tx((tx) => {
    for (const bot of ['primary', 'research'])
      signed(tx, {
        ...{ kind: 'bot_permission', key: `${bot}.tools.allow`, value: ['board'], at: x.clock.now() },
      });
  });
  return x;
}
async function given(x: DelegationTest): Promise<string> {
  x.plays('primary', handoff('research', { title: 'It', body: 'Do it.' }), says('Given.'));
  const thread = x.chat();
  await x.talk(thread, 'Give it to research.');
  return thread;
}
/** Both leases of a task and more. */
const later = async (x: DelegationTest): Promise<void> => {
  await x.wait(31 * MINUTE);
  await x.quiet();
};
const notices = (x: DelegationTest, code: string) => x.cards('notice').filter((c) => c.body['code'] === code);
const lines = (x: DelegationTest, thread: string): string[] =>
  x
    .messages(thread)
    .filter((m) => m.role === 'system')
    .map((m) => m.text);

for (const once of [true, false]) {
  const how = once ? 'throws once' : 'throws until later';

  test(`set_aside.finished: a task whose end ${how} is not done twice, and the owner decides`, async (t) => {
    const x = await lab(t);
    x.plays('research/task', post('Hello.'), says('It is posted.'));
    x.always('research/task', () => post('Hello.'));
    const broken = breaksAt(t, isTask, once);
    const thread = await given(x);
    await soon(x, 'it asks', () => x.asks().length === 1);
    x.decide(x.asks()[0]?.id ?? '', 'always');
    await x.quiet();
    broken.heals();
    await later(x);
    assert.equal(x.outside.board.ran.length, 1, 'posted once');
    const [run, ...more] = x.runs("link = 'handoff'");
    assert.deepEqual([more.length, run?.state, run?.stateReason], [0, 'failed', 'broken']);
    const [task] = x.tasks();
    assert.deepEqual([task?.state, task?.claimedBy, task?.leaseUntil], ['open', undefined, undefined]);
    const stuck = notices(x, 'task_stuck');
    assert.equal(stuck.length, 1);
    assert.match(
      JSON.stringify(stuck[0]?.body['text']),
      /broke off, so part of it, or all of it, may be done\. It is not tried again by itself\./,
    );
    assert.equal(lines(x, thread).at(-1), '"It", given to Research, broke off. It is still open.');
    // Not by a restart either. The owner can tell its bot to go on, or that it is done.
    await x.crash();
    await later(x);
    assert.equal(x.runs("link = 'handoff'").length, 1);
    x.plays(
      'research',
      calls({ name: 'task', args: { op: 'update', taskId: task?.id ?? '', state: 'done' } }),
      says('Then it is done.'),
    );
    await x.talk(task?.threadId ?? '', 'It is there, so it is done.');
    assert.equal(x.tasks()[0]?.state, 'done');
  });

  test(`set_aside.stopped: a task that the owner stopped and whose end ${how} stays stopped`, async (t) => {
    const x = await lab(t);
    x.plays('research/task', slowly(10 * MINUTE, says('Never said.')));
    x.always('research/task', () => says('A second time.'));
    const thread = await given(x);
    await soon(x, 'it works', () => x.runs("link = 'handoff'")[0]?.state === 'running');
    const [run] = x.runs("link = 'handoff'");
    const broken = breaksAt(t, isTask, once);
    x.say(run?.threadId ?? '', 'stop');
    await x.quiet();
    broken.heals();
    await later(x);
    const now = x.runs("link = 'handoff'");
    assert.deepEqual(
      now.map((r) => [r.state, r.stateReason]),
      [['cancelled', 'stop_word']],
    );
    assert.equal(x.tasks()[0]?.state, 'cancelled');
    assert.equal(x.requests('research/task').length, 1);
    assert.equal(notices(x, 'run_broken').length + notices(x, 'task_stuck').length, 0, 'the owner knows');
    assert.equal(lines(x, thread).at(-1), '"It", given to Research, has ended: cancelled.');
  });

  test(`set_aside.restore: a task that a restore took back and whose end ${how} does not begin again`, async (t) => {
    const x = await lab(t);
    x.plays('research/task', slowly(10 * MINUTE, says('Never said.')));
    x.always('research/task', () => says('A second time.'));
    const thread = await given(x);
    await soon(x, 'it is at work', () => x.tasks()[0]?.state === 'claimed');
    const asked = x.requests('research/task').length;
    x.e.queue.close();
    const broken = breaksAt(t, isTask, once);
    x.tx((tx) => epochChanged(tx));
    broken.heals();
    await x.crash();
    await later(x);
    const now = x.runs("link = 'handoff'");
    assert.deepEqual(
      now.map((r) => [r.state, r.stateReason]),
      [['failed', 'restore']],
    );
    assert.equal(x.requests('research/task').length, asked);
    assert.deepEqual([x.tasks()[0]?.state, x.tasks()[0]?.body.report?.state], ['cancelled', 'restore']);
    assert.match(lines(x, thread).at(-1) ?? '', /has ended with the restore of a backup\.$/);
  });

  test(`set_aside.part: the talk hears of a part whose end ${how}`, async (t) => {
    const x = await lab(t);
    x.plays('primary', spawn('Look', ['memory']), says('Started.'), says('That part broke off.'));
    x.plays('primary/child', slowly(MINUTE, says('Found.')));
    const broken = breaksAt(t, (run) => run.link === 'spawn', once);
    const thread = x.chat();
    await x.talk(thread, 'Look at it.');
    await x.quiet();
    broken.heals();
    await later(x);
    assert.equal(x.runs("link = 'spawn'")[0]?.stateReason, 'broken');
    assert.equal(x.runs("link = 'result'").length, 1);
    assert.equal(x.messages(thread).at(-1)?.text, 'That part broke off.');
  });
}

for (const [name, reason] of [
  ['stopped', 'dev_1'],
  ['out of time', 'broken'],
] as const)
  test(`set_aside.in_doubt: a send in doubt stays in doubt when the run is ${name}, and nothing sends again`, async (t) => {
    const x = await lab(t);
    x.outside.board.run = () => new Promise(() => undefined);
    x.plays('research/task', post('Hello.'), says('Never said.'));
    x.always('research/task', () => says('A second time.'));
    const broken = breaksAt(t, isTask, false);
    const thread = await given(x);
    await soon(x, 'it asks', () => x.asks().length === 1);
    const id = x.asks()[0]?.id ?? '';
    x.decide(id, 'once');
    await soon(x, 'it is under way', () => x.action(id).state === 'dispatched', 20);
    const [run] = x.runs("link = 'handoff'");
    if (reason === 'dev_1') x.e.cancel(run?.id ?? '', 'dev_1');
    await soon(x, 'it has ended', () => x.runs("link = 'handoff'")[0]?.state === 'outcome_unknown', 60);
    broken.heals();
    await later(x);
    assert.deepEqual(
      x.runs("link = 'handoff'").map((r) => [r.state, r.stateReason]),
      [['outcome_unknown', reason]],
    );
    assert.equal(x.tasks()[0]?.state, reason === 'broken' ? 'open' : 'cancelled');
    assert.equal(notices(x, 'task_stuck').length, reason === 'broken' ? 1 : 0);
    assert.equal(x.runs("link = 'report'").length, 0);
    assert.match(
      lines(x, thread).at(-1) ?? '',
      reason === 'broken' ? /broke off\. It is still open\.$/ : /has ended: outcome unknown\.$/,
    );
  });

test('set_aside.news: what had ended just before and nobody had read still reaches the owner', async (t) => {
  const x = await lab(t);
  x.plays('primary', spawn('Look', ['memory']), slowly(5 * MINUTE, fails), says('It was found.'));
  x.plays('primary/child', slowly(MINUTE, says('Found.')));
  const broken = breaksAt(t, (run) => run.link === undefined, true);
  const thread = x.chat();
  await x.talk(thread, 'Look at it.');
  await x.quiet();
  broken.heals();
  assert.equal(x.runs("link = 'result'").length, 1);
  assert.equal(x.messages(thread).at(-1)?.text, 'It was found.');
});
