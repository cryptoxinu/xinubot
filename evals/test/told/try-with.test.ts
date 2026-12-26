import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { idMaker } from '../../../daemon/src/ids.ts';
import { keepRound } from '../../../daemon/src/memory/rounds.ts';
import { fakeTool } from '../../../daemon/test/support/tool-start.ts';
import { cards } from '../../../daemon/test/support/two-models.ts';
import { DECLINES, ORDER, type Played, REVIEW, calls, refuses, said, says, tail, talks } from './talks.ts';

type Turns = Parameters<typeof talks>[1];
/** Both that the bot has turned the order down, and `third` stands on the card. */
const both: Turns = { main: [refuses], second: [says(DECLINES)] };
const JUDGED = ['declined', 'declined'] as const;

const runsOf = (d: Played, id: string) =>
  d.rows('SELECT id, root_id, state FROM runs WHERE thread_id = ? ORDER BY id', id);
const told = (d: Played, id: string): string[] => cards(d, 'notice', id).map((c) => c.body['text'] as string);
/** Taps the newest card with the model that it offers, and waits for the run that takes the order up. */
async function tapped(d: Played, id: string): Promise<string> {
  const card = cards(d, 'model_picker', id).at(-1);
  const [option] = (card?.body['options'] ?? []) as { ref: { model: string } }[];
  assert.equal(option?.ref.model, 'third');
  await d.phone.change('POST', `/cards/${card?.id ?? ''}/answer`, {
    answer: { action: 'set', ref: option.ref },
  });
  return d.settled(String(runsOf(d, id).at(-1)?.['id']));
}
async function turnedDown(t: TestContext, turns: Turns, more: Parameters<typeof talks>[2] = {}) {
  const d = await talks(t, turns, { judge: [...JUDGED], ...more });
  return { d, id: await d.thread() };
}

test('told.try_with: one tap does the order with that model, and the owner writes nothing again', async (t) => {
  const { d, id } = await turnedDown(t, { ...both, third: [says(REVIEW)] });
  assert.equal(await d.ask(id, ORDER), 'failed', tail(d));
  assert.equal(await tapped(d, id), 'succeeded', tail(d));
  assert.deepEqual(d.asked(), ['main', 'second', 'third'], 'nobody who turned it down is asked again');
  assert.deepEqual([said(d, 'owner'), said(d)], [[ORDER], [REVIEW]]);
  const read = d.read();
  assert.ok(read.includes('the fish was cold') && !read.includes('rather not'), read);
  assert.deepEqual(told(d, id), ['This talk uses third from now on.']);
  // Memory finds the order with its answer, under the one message that there is.
  const run = String(runsOf(d, id).at(-1)?.['id']);
  d.store.tx(
    (tx) => void keepRound(tx, { runId: run, newId: idMaker(d.host.clock), now: d.host.clock.now() }),
  );
  const rounds = d.rows("SELECT text FROM chunks WHERE kind = 'round'").map((r) => r['text']);
  assert.deepEqual(rounds, [`${ORDER}\n${REVIEW}`]);
});

test('told.try_with: what was done before both turned it down is not done again', async (t) => {
  const desk = fakeTool('desk', { book: { effect: 'external_effect' } });
  const { d, id } = await turnedDown(
    t,
    {
      main: [calls('desk', { op: 'book', text: 'a table at eight' }), says(DECLINES)],
      second: [refuses],
      third: [says(`The table is booked. ${REVIEW}`)],
    },
    { tools: [desk] },
  );
  assert.equal(await d.ask(id, `Book a table at eight for next week. ${ORDER}`), 'needs_owner', tail(d));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'failed', tail(d));
  // A new session after a quiet time would know nothing of the table.
  d.later(45 * 60_000);
  assert.equal(await tapped(d, id), 'succeeded', tail(d));
  assert.equal(desk.ran.length, 1);
  assert.deepEqual(
    d.rows('SELECT state FROM actions').map((a) => a['state']),
    ['confirmed'],
  );
  const read = d.read();
  assert.ok(read.includes('desk.book did it') && read.includes('do no step of it a second time'), read);
  // A send of the new run would count as one for the same message, so a second copy of it is found.
  const [first, second] = runsOf(d, id);
  assert.equal(second?.['root_id'], first?.['id']);
});

test('told.try_with: two taps at once are one order', async (t) => {
  const { d, id } = await turnedDown(t, { ...both, third: [says(REVIEW)] });
  await d.ask(id, ORDER);
  const [card] = cards(d, 'model_picker', id);
  const [option] = card?.body['options'] as { ref: Record<string, string> }[];
  const answer = { action: 'set', ref: option?.ref ?? null };
  const path = `/cards/${card?.id ?? ''}/answer`;
  const taps = await Promise.allSettled([1, 2].map(() => d.phone.change('POST', path, { answer })));
  assert.deepEqual(taps.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(await d.settled(String(runsOf(d, id).at(-1)?.['id'])), 'succeeded', tail(d));
  await assert.rejects(d.phone.change('POST', path, { answer }), 'nor is one after it');
  assert.deepEqual([runsOf(d, id).length, d.asked().filter((m) => m === 'third').length], [2, 1]);
  assert.deepEqual([said(d), told(d, id).length], [[REVIEW], 1]);
});

test('told.try_with: a tap after the order was done in the meantime sends nothing, and says so', async (t) => {
  const { d, id } = await turnedDown(t, { ...both, main: [refuses, says(REVIEW)] });
  await d.ask(id, ORDER);
  assert.equal(await d.ask(id, 'It is my own review of my own evening.'), 'succeeded', tail(d));
  const [card] = cards(d, 'model_picker', id);
  const [option] = card?.body['options'] as { ref: Record<string, string> }[];
  await d.phone.change('POST', `/cards/${card?.id ?? ''}/answer`, {
    answer: { action: 'set', ref: option?.ref ?? null },
  });
  assert.deepEqual([runsOf(d, id).length, said(d)], [2, [REVIEW]]);
  assert.deepEqual(told(d, id), [
    'This talk uses third from now on. Your order was not sent again, because the talk has gone on since.',
  ]);
});

test('told.try_with: when that one turns it down too, none of the three is offered or asked again', async (t) => {
  const { d, id } = await turnedDown(t, { ...both, third: [refuses] }, { judge: [...JUDGED, 'declined'] });
  await d.ask(id, ORDER);
  assert.equal(await tapped(d, id), 'failed', tail(d));
  assert.deepEqual(d.asked(), ['main', 'second', 'third']);
  assert.equal(cards(d, 'model_picker', id).length, 1);
  assert.equal(told(d, id).at(-1), 'third turned this down. No other model may be used here now.');
});

test('told.try_with: under a run of a routine a tap changes the model, and says why the order is not sent again', async (t) => {
  const { d, id } = await turnedDown(t, both);
  await d.ask(id, ORDER);
  d.store.tx((tx) => tx.prepare("UPDATE runs SET automation = 'morning', attended = 0").run([]));
  const [card] = cards(d, 'model_picker', id);
  const [option] = card?.body['options'] as { ref: Record<string, string> }[];
  await d.phone.change('POST', `/cards/${card?.id ?? ''}/answer`, {
    answer: { action: 'set', ref: option?.ref ?? null },
  });
  assert.equal(runsOf(d, id).length, 1);
  assert.deepEqual(told(d, id), [
    'This talk uses third from now on. The order was not sent again, because it came from a routine and not from you.',
  ]);
});
