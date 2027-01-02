import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { pointsAtWork, saysUndo } from '../../src/tasks/teach/undoing.ts';
import { calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

const TRIP: JsonObject = proposal({
  ...{ title: 'Trip', when: 'Whenever I ask for a trip' },
  sources: [{ label: 'Kestrel', name: 'Kestrel', site: null }],
});

const TAKES_IT_BACK = `Undo that.
Sorry, undo that, I misspoke.
Nope, undo.
Can we undo that?
Take back what I said.
Forget what I just said.
Roll it back.
I changed my mind, no German.
I made a mistake, undo it.
That was wrong, take it back.
Reverse that.
I want the old one back.
Nimm das zurück.
take that back
never mind that rule
Can you take that back?
Undo it please, thanks
Could you please revert the last change?
Oh no, undo undo
undo
Please put it back the way it was.
Go back to how it was before.
Mach das rückgängig.
Kannst du das rückgängig machen?
Deshazlo.
Puedes deshacer eso?
Annule ça.
Peux-tu annuler ça ?
Scratch that.
Scrap that rule.
Bring back the old rule.
Drop that rule again.
Undo the German rule.
Undo that German thing.
I want that undone.
I'd like to undo what I just said.
Make it like it was before.
Let's undo that.
Take that rule back, it was a bad idea.
Sorry, wrong. Take it back.
Oops, undo!
Wait, no, undo that change.
Forget that.
Please unlearn that.
Is it possible to undo that?
Actually, roll that back please.
That should be undone.
Vergiss das.
Olvida eso.
Oublie ça.
Leave it as it was.
Change it back.
Switch it back please.
Can I take that back?
undo the last thing you learnt
German was a mistake.`.split('\n');
const MAY_TAKE_IT_BACK = `Hmm, that was a mistake.
Not what I meant.
Never mind.
I changed my mind.
That was wrong.
Cancel that.
No, not like that.
No German.
Undo the red one.
Put that back to Tuesday.
Take it back to the shop.
Do not send it yet.
Get rid of that.
Disregard it.
Kill that rule.
English again please.
We can do without that.`.split('\n');
const IS_OF_SOMETHING_ELSE = `Cancel my trip to Rome.
Cancel my trip.
Cancel that order.
Undo my booking.
Good night.
Please undo the booking.
Undo my last order.
Sleep well.
What did you undo?
Did you undo that?
Don't undo that.
Do not take that back.
Forget the milk.
Thanks, that is lovely.
Drop the parcel at the desk.
I want my money back.
Take the books back.
Call me back.
Go back to the first chapter.
Cancel my trip, I changed my mind.
Stop the music.
Delete the file.
Put the chairs back.
When will Tom be back?
How does undo work?
Roll back the deployment.
Remove the second photo.
Can you cancel my flight?
Give me the car back.
What was that before?
Great, thanks!
Why did you undo that?
Return the shoes to the shop.
Cancel the meeting with Ida.
Forget about dinner tonight.
Book it for Tuesday.`.split('\n');

test('undo.words: right after a change any words of taking back are of it, and work on a thing never is (TK-27)', () => {
  const changes = [{ kind: 'rule' as const, about: 'Always answer in German' }];
  const of = (words: string) => saysUndo(words, { changes, isFresh: true }).says;
  assert.ok(TAKES_IT_BACK.length >= 40 && IS_OF_SOMETHING_ELSE.length >= 30);
  for (const words of TAKES_IT_BACK) assert.equal(of(words), 'yes', words);
  for (const words of MAY_TAKE_IT_BACK) assert.equal(of(words), 'ask', words);
  for (const words of IS_OF_SOMETHING_ELSE) assert.equal(of(words), 'no', words);
  const value = [{ kind: 'value' as const, about: 'password code login point.me' }];
  const ofValue = (words: string) => saysUndo(words, { changes: value, isFresh: true }).says;
  for (const words of ['Use the old password again.', 'Undo the new password.', 'I want the old one back.'])
    assert.equal(ofValue(words), 'yes', words);
});

test('undo.words: what the owner says decides whether a change is taken back, and no model (R-529)', () => {
  const of = (words: string) => saysUndo(words, { names: ['trip'] }).says;
  for (const words of [
    'Please undo the last change of the trip task.',
    ...['Undo the last rule.', 'Take back what I taught you.', 'Undo the trip.'],
  ])
    assert.equal(of(words), 'yes', words);
  for (const words of [
    ...['Undo the red one.', 'Cancel that.', 'No, not like that.', 'Put that back to Tuesday.'],
    // Other talk lies between, so these can be of anything (TK-30).
    ...[
      'Undo that.',
      'Take that back.',
      'Revert it, please.',
      'Forget that.',
      'No, scrap it.',
      'Could you undo that?',
    ],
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

test('undo.words: a real undo works however it is said, and the model has only to call it (TK-27)', async (t) => {
  const obeys: { last: () => string } = { last: () => '' };
  const d = await teachDay(t, {
    // The model calls the undo of its own accord, whatever the note asks.
    chat: (seen) =>
      (seen.blocks.at(-1)?.body ?? '').includes('tool_result')
        ? says('')
        : calls('tool_call', {
            ...{ op: 'call', name: 'skill', operation: 'teach' },
            args: { messageIds: [obeys.last()], as: 'undo' },
          }),
  });
  obeys.last = () =>
    String(d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1")[0]?.['id']);
  const thread = await d.thread();
  const rules = (): string => d.file('bots/primary/corrections.md') ?? '';
  for (const words of [
    ...['Sorry, undo that, I misspoke.', 'Can we undo that?', 'Take back what I said.', 'Roll it back.'],
    ...['Forget what I just said.', 'I changed my mind, no German.', 'That was wrong, take it back.'],
    ...['Nimm das zurück.', 'Never mind that rule.'],
  ]) {
    await d.ask(thread, 'Always answer in German.');
    assert.match(rules(), /German/, words);
    await d.ask(thread, words);
    assert.doesNotMatch(rules(), /German/, words);
    assert.equal(d.question(thread), null, words);
  }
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
