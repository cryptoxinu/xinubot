import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { actionsWhere } from '../../src/engine/rows.ts';
import { soon, until } from '../support/engine-start.ts';
import { type LoopTest, MAIN, calls, loopLab, says } from '../support/loop-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { randomFrom } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { messagesIn, refusalOf } from '../support/wire-check.ts';

const INTERRUPTIONS = 200;
const turnOf = () => new Promise((resolve) => setImmediate(resolve));
const read = (n: number) => ({ name: 'desk', args: { op: 'read', n } });
/** How often these words stand in the texts of a request. */
const timesIn = (s: Seen | undefined, text: string): number =>
  (s?.blocks ?? []).filter((b) => b.text?.includes(text) === true).length;

/** Which call a block of a request is, or answers. */
const idOf = (b: Seen['blocks'][number] | undefined): unknown =>
  (JSON.parse(b?.body ?? '[]') as unknown[])[0];

const heard = (x: LoopTest, words: string) => (): boolean => x.deltas.some((d) => d.text.includes(words));

/** Moments of a run, and what tells that they are there. */
const MOMENTS: [string, (x: LoopTest, ran: () => number) => () => boolean][] = [
  ['before the first word', (x) => () => x.script.seen.length === 1],
  ['between two words, with a call to come', (x) => heard(x, 'I look')],
  ['while a tool works', (_, ran) => () => ran() === 1],
  ['while the last answer comes', (x) => heard(x, 'the end')],
];

test('steer.each_moment: words of the owner are read once, after the results, whenever they come', async (t) => {
  for (const [when, there] of MOMENTS) {
    const desk = fakeTool('desk', {
      read: {
        does: async (_, ctx) => {
          await new Promise<void>((resolve) => ctx.clock.setTimer(2_000, resolve));
          return words('a page');
        },
      },
    });
    const first: Turn = {
      events: [
        { stall_ms: 1_000 },
        { text: 'I look.' },
        { stall_ms: 1_000 },
        { tool_call: read(1) },
        { stop: 'tool_calls' },
      ],
    };
    const last: Turn = { events: [{ text: 'the end' }, { stall_ms: 1_000 }, { stop: 'end' }] };
    const x = await loopLab(t, [first, last, says('here it is'), says('later')], {
      models: [{ ...MAIN, bindsHistory: true }],
      tools: [desk],
    });
    x.policy.allow('desk.read');
    const thread = x.thread();
    const run = x.say(thread, 'which lamp?');
    await soon(
      x,
      when,
      there(x, () => desk.ran.length),
      50,
    );
    const steered = x.say(thread, 'the blue one');
    await soon(x, 'it ends', () => ['succeeded', 'failed'].includes(x.run(run).state), 50);
    assert.equal(steered, run, `${when}: it belongs to the run at work`);
    assert.equal(x.run(run).state, 'succeeded', when);
    const requests = x.script.seen;
    // Only words that come with the last answer cost one more request.
    assert.equal(requests.length, when.includes('last') ? 3 : 2, when);
    const at = requests.findIndex((s) => timesIn(s, 'the blue one') > 0);
    assert.ok(at > 0, when);
    for (const s of requests.slice(at)) assert.equal(timesIn(s, 'the blue one'), 1, when);
    // After the results of the step, and never between a call and its result.
    const blocks = requests[at]?.blocks ?? [];
    const result = blocks.findLastIndex((b) => b.type === 'tool_result');
    const call = blocks.findLastIndex((b) => b.type === 'tool_call');
    assert.ok(call >= 0 && result > call, `${when}: the call and then its result`);
    assert.equal(idOf(blocks[result]), idOf(blocks[call]), when);
    assert.ok(blocks.findIndex((b) => b.text?.includes('the blue one') === true) > result, when);
    const all = x.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM runs').get([]));
    assert.equal(all?.['n'], 1, `${when}: no run of its own`);
    // The next run finds it in its place, once.
    x.script.script.turns.length = requests.length;
    x.script.add(says('later'));
    await x.ask(thread, 'thanks');
    x.script.check();
    assert.equal(timesIn(x.script.seen.at(-1), 'the blue one'), 1, when);
  }
});

test('steer.crash: words that came while the answer was under way are read with the question after a crash', async (t) => {
  const x = await loopLab(t, [{ events: [{ stall_ms: 60_000 }, { stop: 'end' }] }, says('both')]);
  const thread = x.thread();
  const run = x.say(thread, 'finish the report');
  await until('it is asked', () => x.script.seen.length === 1);
  assert.equal(x.say(thread, 'and water the plants'), run);
  await x.crash();
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded');
  for (const text of ['finish the report', 'and water the plants'])
    assert.equal(timesIn(x.script.seen.at(-1), text), 1, text);
});

test('steer.each_moment: a stop word is never read by the model as words', async (t) => {
  const x = await loopLab(t, [{ events: [{ text: 'I begin' }, { stall_ms: 60_000 }, { stop: 'end' }] }]);
  const thread = x.thread();
  const run = x.say(thread, 'write a long story');
  await until('it speaks', () => x.deltas.length > 0);
  const before = x.clock.now();
  x.say(thread, 'stop');
  await x.settled(run);
  assert.equal(x.run(run).state, 'cancelled');
  assert.ok(x.clock.now() - before < 1_000);
  x.script.add(says('ok'));
  await x.ask(thread, 'and now a short one');
  assert.equal(timesIn(x.script.seen.at(-1), 'I begin'), 1, 'what it had said stays');
});

/** One conversation after the other, each of them stopped at one of its moments. */
async function interrupted(t: TestContext): Promise<{
  x: LoopTest;
  /** Runs one, stops it at the moment `k` and answers how many moments there were. */
  once: (k: number) => Promise<{ moments: number; run: string; thread: string }>;
}> {
  let moments = 0;
  let stopAt = Number.POSITIVE_INFINITY;
  let run = '';
  const tick = (): void => {
    moments += 1;
    if (moments === stopAt)
      queueMicrotask(() => {
        x.e.cancel(run, 'owner');
      });
  };
  const does = async (): Promise<ReturnType<typeof words>> => {
    tick();
    await turnOf();
    tick();
    return words('done');
  };
  const desk = fakeTool('desk', {
    read: { does },
    keep: { effect: 'internal_write', does },
    send: { effect: 'external_effect', does },
  });
  const x = await loopLab(t, [], { loopback: true, wire_: 'anthropic', tools: [desk] });
  x.policy.allow('desk.read', 'desk.keep', 'desk.send');
  const tx = x.store.tx.bind(x.store);
  x.store.tx = (fn) => {
    const result = tx(fn);
    tick();
    return result;
  };
  const push = x.deltas.push.bind(x.deltas);
  x.deltas.push = (...d) => {
    tick();
    return push(...d);
  };
  const think = { think: 'what now' };
  const turns = (id: number): Turn[] => [
    {
      events: [
        think,
        { text: 'first I look' },
        ...calls(read(id), read(id + 0.5), { name: 'desk', args: { op: 'send', text: `letter ${id}` } })
          .events,
      ],
    },
    { events: [think, ...calls({ name: 'desk', args: { op: 'keep', n: id } }, read(id)).events] },
    says('all done', [think]),
  ];
  let id = 0;
  return {
    x,
    async once(k) {
      const thread = x.thread();
      x.script.script.turns.length = x.script.seen.length;
      x.script.add(...turns(++id));
      moments = 0;
      stopAt = k;
      run = x.say(thread, `letter ${id}, please`);
      const ran = desk.ran.length;
      await x.settled(run);
      stopAt = Number.POSITIVE_INFINITY;
      const sent = desk.ran.slice(ran).filter((r) => r.op === 'send').length;
      assert.ok(sent <= 1, `sent ${sent} times`);
      return { moments, run, thread };
    },
  };
}

test(`interrupt.random_point: ${INTERRUPTIONS} stops at any moment leave a conversation that goes on`, async (t) => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  console.log(`interrupt.random_point: seed ${seed}`);
  const ends = new Map<string, number>();
  const random = randomFrom(seed);
  const { x, once } = await interrupted(t);
  const whole = await once(Number.POSITIVE_INFINITY);
  assert.equal(x.run(whole.run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  assert.equal(x.script.seen.length, 3);
  for (let i = 0; i < INTERRUPTIONS; i++) {
    const k = 1 + random(whole.moments);
    const what = `seed ${seed}, stop ${i} at moment ${k} of ${whole.moments}`;
    const began = x.clock.now();
    const { run, thread } = await once(k);
    assert.ok(x.clock.now() - began < 1_000, what);
    const { state } = x.run(run);
    ends.set(state, (ends.get(state) ?? 0) + 1);
    assert.ok(['cancelled', 'outcome_unknown', 'succeeded'].includes(state), `${what}: ${state}`);
    const unsure = x.store.readTx((r) => actionsWhere(r, "run_id = ? AND state = 'unconfirmed'", [run]));
    if (state !== 'succeeded') assert.equal(state === 'outcome_unknown', unsure.length > 0, what);
    const open = x.store.readTx((r) =>
      r.prepare("SELECT id FROM steps WHERE run_id = ? AND status = 'started'").all([run]),
    );
    assert.deepEqual(open, [], what);

    x.script.script.turns.length = x.script.seen.length;
    x.script.add(says('ready'));
    const next = await x.ask(thread, 'go on');
    assert.equal(x.run(next).state, 'succeeded', `${what} ${x.f.lines.slice(-4).join('')}`);
    x.script.check();
    const sent = messagesIn(x.server?.calls().at(-1) ?? { body: '{}' });
    assert.equal(refusalOf(sent), null, `${what} ${JSON.stringify(sent)}`);
    const texts = sent.flatMap((m) => m.content.map((b) => b.text ?? ''));
    assert.equal(texts.filter((s) => s.includes(', please')).length, 1, `${what}: read once`);
  }
  for (const r of x.server?.calls() ?? []) assert.equal(refusalOf(messagesIn(r)), null);
  console.log(
    `interrupt.random_point: ${JSON.stringify(Object.fromEntries(ends))} of ${whole.moments} moments`,
  );
  assert.ok((ends.get('cancelled') ?? 0) > INTERRUPTIONS / 2);
});
