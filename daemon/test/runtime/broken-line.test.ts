import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CardRecord } from '@xinu/proto';
import { noticeActs } from '../../src/gateway/ports.ts';
import { cardRecord } from '../../src/store/index.ts';
import { type LoopTest, MAIN, loopLab, says, textOf } from '../support/loop-lab.ts';
import type { ScriptEvent, Turn } from '../support/scripted-provider/script.ts';
import { DEVICE } from '../support/temp-store.ts';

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
/** A chat with one model alone, whose connection broke. */
async function broken(t: TestContext, events: ScriptEvent[]) {
  const x = await loopLab(t, [{ events }], ALONE);
  const thread = x.thread();
  const run = await x.ask(thread, ORDER);
  x.script.check();
  assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', 'connection_broke']);
  // No two runs of a talk begin in the same millisecond.
  await x.clock.advance(1);
  return { x, thread, run };
}

for (const [where, events] of [
  ['before a word', [{ cut: true }]],
  ['in the middle of the answer', HALF.events],
] as const)
  test(`broken.one_tap: with one model alone the chat says that the connection broke, ${where}, and one tap asks again`, async (t) => {
    const { x, thread, run } = await broken(t, [...events]);
    assert.equal(x.script.seen.length, 1, 'what may be billed is not sent again unasked');
    const { body } = noticeOf(x, run);
    assert.match(body.text, /^The connection to the model broke before the answer was complete/);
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

test('broken.gone_on: a tap after the talk has gone on sends nothing, and the notice says why', async (t) => {
  const { x, thread, run } = await broken(t, HALF.events);
  x.script.add(says('A redwood.'));
  await x.ask(thread, 'Well?');
  assert.equal(tap(x, run), 'stays');
  const { body } = noticeOf(x, run);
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
