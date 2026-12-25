import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { pointsAtWork, saysUndo } from '../../src/tasks/teach/undoing.ts';
import { decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

const TRIP: JsonObject = proposal({
  ...{ title: 'Trip', when: 'Whenever I ask for a trip' },
  sources: [{ label: 'Kestrel', name: 'Kestrel', site: null }],
});

test('undo.words: what the owner says decides whether a change is taken back, and no model (R-529)', () => {
  const of = (words: string) => saysUndo(words, ['trip']);
  for (const words of [
    ...[
      'Undo that.',
      'Please undo the last change of the trip task.',
      'Take that back.',
      'Revert it, please.',
    ],
    ...['Undo the last rule.', 'Forget that.', 'No, scrap it.', 'Could you undo that?'],
  ])
    assert.equal(of(words), 'yes', words);
  for (const words of [
    'Undo the red one.',
    'Cancel that.',
    'No, not like that.',
    'Put that back to Tuesday.',
  ])
    assert.equal(of(words), 'ask', words);
  for (const words of [
    ...['Cancel my flight to Porto.', 'Please undo the booking.', 'Sleep well.', 'What did you undo?'],
    ...['Forget the milk.', 'Thanks, that is lovely.', 'Drop the parcel at the desk.', 'Undo my last order.'],
  ])
    assert.equal(of(words), 'no', words);
});

test('undo.words: a model that takes any sentence for an undo loses no task', async (t) => {
  const d = await teachDay(t, { writes: () => TRIP, chat: decidesBy(() => ({ as: 'undo', task: 'trip' })) });
  const thread = await d.thread();
  await d.ask(thread, 'Whenever I ask for a trip, check Kestrel.');
  assert.ok(d.task('trip') !== null);
  // The model calls the tool of its own accord, whatever the note asks.
  const insists = (words: string) => d.ask(thread, words);
  for (const words of [
    'Cancel my trip to Porto.',
    'Please undo the booking.',
    'Stop the trip, it is too long.',
  ]) {
    await insists(words);
    assert.ok(d.task('trip') !== null, words);
    assert.equal(d.question(thread), null, words);
  }
  // It may mean the task, and nothing would be left of it: a card, and nothing before the tap.
  await insists('Undo that.');
  assert.ok(d.task('trip') !== null);
  const card = d.question(thread);
  assert.match(card?.prompt ?? '', /Take the last change of Trip back\? the task Trip would hold no more\./i);
  await d.phone.answer(card?.id ?? '', { option: card?.options[0] ?? '' });
  assert.equal(d.task('trip'), null);
});

test('undo.words: right after the answer that taught, "undo that" needs no card', async (t) => {
  const d = await teachDay(t, { writes: () => TRIP });
  const thread = await d.thread();
  await d.ask(thread, 'Whenever I ask for a trip, check Kestrel.');
  await d.ask(thread, 'Undo that.');
  assert.equal(d.task('trip'), null);
  assert.equal(d.question(thread), null);
});

test('save_what_you_did: words that only point at work make no task, and the bot asks which one', async (t) => {
  for (const words of [
    ...['Save what you just did.', 'Please keep that for next time', 'Remember how you did that.'],
    ...['Do it like that next time.', 'Save this as a task.', 'Great, save that!'],
  ])
    assert.ok(pointsAtWork(words), words);
  for (const words of [
    'Save what you just did for flights: check Kestrel first.',
    'Whenever I ask for a trip, do it like that.',
    'Remember that I like aisle seats.',
    'Do it like that for my invoices.',
  ])
    assert.equal(pointsAtWork(words), false, words);

  const d = await teachDay(t, {
    writes: () => TRIP,
    chat: decidesBy(
      () => ({ as: 'task' }),
      () => says('Here you are.'),
    ),
  });
  const thread = await d.thread();
  await d.ask(thread, 'Save what you just did.');
  assert.equal(d.said(thread).text, 'Which one do you mean? Say in a few words what I should do, and when.');
  assert.deepEqual(d.said(thread).receipts, []);
  assert.deepEqual(d.rows("SELECT 1 FROM home_paths WHERE path LIKE '%/task.json'"), []);
  assert.equal(d.writers().length, 0, 'nobody is asked to write it up');
});
