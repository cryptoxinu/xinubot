import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CardRecord } from '@xinu/proto';
import { noticeActs } from '../../src/gateway/ports.ts';
import { cardRecord } from '../../src/store/index.ts';
import { type LoopTest, MAIN, calls, loopLab, says, textOf } from '../support/loop-lab.ts';
import type { ScriptEvent, Turn } from '../support/scripted-provider/script.ts';
import { DEVICE } from '../support/temp-store.ts';
import { until } from '../support/engine-start.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const ORDER = 'Which tree is the tallest?';
const HALF: Turn = { events: [{ text: 'It is a' }, { cut: true }] };
const FREE = { input: 0, output: 0 };
/** Nobody stands behind it. */
const ALONE = { models: [MAIN] };

const cardsOf = (x: LoopTest, runId: string): CardRecord[] =>
  x.store.readTx((r) => r.prepare('SELECT * FROM cards WHERE run_id = ?').all([runId]).map(cardRecord));
function noticeOf(x: LoopTest, runId: string) {
  const [card, ...more] = cardsOf(x, runId);
  assert.ok(card?.kind === 'notice' && more.length === 0, JSON.stringify([card, ...more]));
  return card;
}
/** The one tap, as the route of the cards passes it on. */
const tap = (x: LoopTest, runId: string): unknown => {
  const { act } = noticeActs.get('connection_broke') ?? assert.fail('nobody hears the tap');
  let became: unknown;
  x.tx((t) => {
    became = act(t, noticeOf(x, runId), 'go_on', { deviceId: DEVICE, kind: 'mac', epoch: 1 });
  });
  return became;
};
/** A chat with one model alone, whose connection broke, or which said nothing more for so long. */
async function broken(t: TestContext, events: ScriptEvent[], silentMs = 0) {
  const x = await loopLab(t, [{ events }], { ...ALONE, ...(silentMs > 0 ? { loopback: true } : {}) });
  const thread = x.thread();
  const run = x.say(thread, ORDER);
  if (silentMs > 0) {
    await until('it is asked', () => x.script.seen.length > 0);
    if (events.some((e) => 'text' in e)) await until('it speaks', () => x.deltas.length > 0);
    await x.clock.advance(silentMs - 1_000);
    assert.equal(x.run(run).state, 'running', 'it has its time');
    await x.clock.advance(1_000);
  }
  await x.settled(run);
  x.script.check();
  const reason = silentMs > 0 ? 'model_silent' : 'connection_broke';
  assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', reason]);
  // No two runs of a talk begin in the same millisecond.
  await x.clock.advance(1);
  return { x, thread, run };
}

const LOST = /^The connection to the model broke before the answer was complete/;
const LATE = /^The model did not answer in time/;
const STALL = { stall_ms: 1e9 };
for (const [where, events, silentMs, says_] of [
  ['the connection broke before a word', [{ cut: true }], 0, LOST],
  ['the connection broke in the middle of the answer', HALF.events, 0, LOST],
  ['the model never began to answer', [STALL], 120_000, LATE],
  ['the model stopped in the middle of the answer', [{ text: 'It is a' }, STALL], 60_000, LATE],
] as [string, ScriptEvent[], number, RegExp][])
  test(`broken.one_tap: with one model alone the chat says that ${where}, and one tap asks again`, async (t) => {
    const { x, thread, run } = await broken(t, events, silentMs);
    assert.equal(x.script.seen.length, 1, 'what may be billed is not sent again unasked');
    const { body } = noticeOf(x, run);
    assert.match(body.text, says_);
    assert.match(body.text, /try again\? The provider may bill/);
    assert.deepEqual(body.actions, ['go_on', 'ack']);
    assert.deepEqual(
      x.messages(thread).map((m) => m.text),
      [ORDER],
    );

    x.script.add(says('A redwood.'));
    assert.equal(tap(x, run), 'final');
    const next = x.store.readTx((r) =>
      String(r.prepare('SELECT id FROM runs WHERE root_id = ? AND id <> root_id').get([run])?.['id']),
    );
    x.e.notify(thread);
    await x.settled(next);
    x.script.check();
    assert.equal(x.run(next).state, 'succeeded', x.f.lines.slice(-8).join(''));
    assert.equal(textOf(x.script.seen[1]).split(ORDER).length, 2, 'the model reads the order once');
    assert.deepEqual(
      x.messages(thread).map((m) => m.text),
      [ORDER, 'A redwood.'],
      'the owner has typed nothing anew',
    );
  });

for (const [events, silentMs, says_] of [
  [HALF.events, 0, LOST],
  [[STALL], 120_000, LATE],
] as [ScriptEvent[], number, RegExp][])
  test(`broken.gone_on: a tap after the talk has gone on sends nothing, and the notice says why (${silentMs} ms)`, async (t) => {
    const { x, thread, run } = await broken(t, events, silentMs);
    x.script.add(says('A redwood.'));
    await x.ask(thread, 'Well?');
    assert.equal(tap(x, run), 'stays');
    const { body } = noticeOf(x, run);
    assert.match(body.text, says_);
    assert.match(body.text, /was not sent again, because the talk has gone on since/);
    assert.deepEqual(body.actions, ['ack']);
    assert.equal(x.script.seen.length, 2);
  });

test('broken.free: a model that costs nothing is asked once more by itself', async (t) => {
  const x = await loopLab(t, [HALF, says('A redwood.')], ALONE);
  x.price('fake', 'main', FREE);
  const run = await x.ask(x.thread(), ORDER);
  x.script.check();
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  assert.deepEqual(cardsOf(x, run), []);
});

test('broken.unattended: work that nobody watches leaves no notice', async (t) => {
  const x = await loopLab(t, [HALF], ALONE);
  const run = await x.unattended(x.thread(), 'Look at the trees.');
  x.script.check();
  assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', 'connection_broke']);
  assert.deepEqual(cardsOf(x, run), []);
});

test('broken.long: long work goes on by itself, and the broken request counts in the costs and against the limit of the day', async (t) => {
  const PAGES = 10;
  const desk = fakeTool('desk', { read: { does: ({ n }) => words(`page ${JSON.stringify(n)}`) } });
  const pages = Array.from({ length: PAGES }, (_, n) => calls({ name: 'desk', args: { op: 'read', n } }));
  const x = await loopLab(t, [...pages, HALF, says('All are read.')], { ...ALONE, tools: [desk] });
  x.policy.allow('desk.read');
  const costs = (): number[] =>
    x.store.readTx((r) =>
      r
        .prepare('SELECT cost_micro FROM usage ORDER BY rowid')
        .all([])
        .map((u) => Number(u['cost_micro'])),
    );
  const sum = (all: number[]): number => all.reduce((n, c) => n + c, 0);
  const run = await x.ask(x.thread(), 'Read all ten.');
  assert.deepEqual([x.run(run).state, x.run(run).waitRef], ['needs_owner', 'provider']);
  const before = costs();
  const broken = before.at(-1) ?? 0;
  assert.ok(before.length === PAGES + 1 && broken > 0, JSON.stringify(before));

  // What is left of the day would be enough for the repeat if the broken request did not count.
  x.limit('day', (sum(before) + broken / 2) / 1_000_000);
  await x.clock.advance((x.run(run).waitUntil ?? 0) - x.clock.now());
  await until('it is refused', () => x.run(run).waitRef === 'budget');
  assert.equal(x.script.seen.length, PAGES + 1);

  x.limit('day', 100);
  await until('it is done', () => x.run(run).state === 'succeeded');
  x.script.check();
  const after = costs();
  assert.ok(after.length === PAGES + 2 && after.every((c) => c > 0), JSON.stringify(after));
  assert.equal(x.run(run).spentMicro, sum(after));
  assert.equal(desk.ran.length, PAGES, 'nothing is read again');
});
