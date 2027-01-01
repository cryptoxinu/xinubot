import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isEvident, takesAway, takesRuleAway } from '../../src/tasks/teach/evident.ts';
import type { Home } from '../../src/tasks/schema/types.ts';

// What the owner's own words prove of a teaching, without what any model takes them for (R-700, R-709).

const TASKS = [
  { name: 'van-hire', title: 'Van hire', places: ['Boxmove', 'Vanly'] },
  { name: 'meal-plan', title: 'Meal plan', places: ['Ladle'] },
];
const evident = (words: string, home: Home, task?: string, read?: string, taught?: string): boolean =>
  isEvident(
    words,
    { home, ...(task === undefined ? {} : { task }) },
    { message: words, tasks: TASKS, read, taught },
  );

test('evident: a rule of the bot says that it lasts, or speaks of all its answers', () => {
  for (const words of [
    'From now on end every answer with a question.',
    "You don't have to answer in German any more.",
    'Keep the answers short, please.',
    'Short answers are best for me.',
  ])
    assert.equal(evident(words, 'bot_rule'), true, words);
  for (const words of [
    'Keep the answer short.',
    'Keep the answers short this time.',
    'Mentioning the deposit is something that I like to see.',
    'I have never been there, compare flights.',
    'Keep the answer short. From now on use bullet points.',
  ])
    assert.equal(evident(words, 'bot_rule'), false, words);
});

test('evident: a rule for all bots names them, too', () => {
  assert.equal(evident('All of you: never write to my landlord.', 'all_bots_rule'), true);
  assert.equal(evident('Keep the answer short.', 'all_bots_rule'), false);
  assert.equal(evident('Never write to my landlord.', 'all_bots_rule'), false);
});

test('evident: a rule of a task is of that task, and for more than now', () => {
  assert.equal(evident('In the van hire, never take a convertible.', 'task_rule', 'van-hire'), true);
  assert.equal(evident('Not Boxmove any more.', 'task_rule', 'van-hire'), true);
  assert.equal(evident('In the van hire, never take a convertible.', 'task_rule', 'meal-plan'), false);
  assert.equal(evident('Skip the diesel.', 'task_rule', 'van-hire'), false);
  // Nothing in these words names the task. Code itself took them for it, or the model alone did.
  assert.equal(evident('Never take a convertible.', 'task_rule', 'van-hire', 'van-hire'), true);
  assert.equal(evident('Never take a convertible.', 'task_rule', 'van-hire'), false);
});

test('evident: a task says when it is to be done, or that it is one', () => {
  for (const words of [
    'Whenever I ask for a van, check Boxmove.',
    'When I want a meal plan, look at Ladle first, would you.',
    'Save what you just did as a task.',
    'This is how I want my invoices done: download them, rename them by date, put them in Taxes.',
    'Here is how we handle our receipts: scan them, then file them.',
  ])
    assert.equal(evident(words, 'task'), true, words);
  for (const words of [
    'Compare the two vans.',
    'Book it whenever you are ready.',
    'Do it again.',
    'This is how I want it done.',
    'This is how I like the table.',
    'This is how I want the invoices done today: only the two from May.',
  ])
    assert.equal(evident(words, 'task'), false, words);
});

test('evident: right after a task was taught, one thing more belongs to it, and an errand or a remark does not', () => {
  const VAN = 'van-hire';
  for (const words of [
    'Rates at Loadhop too. Then one pick.',
    'Rates at Loadhop as well.',
    'Also the small trucks at Loadhop.',
  ])
    for (const home of ['task', 'task_rule'] as const) {
      assert.equal(evident(words, home, VAN, VAN, VAN), true, words);
      // Nothing was taught right before it, it was another task, or code has not taken the words for this one.
      assert.equal(evident(words, home, VAN, VAN), false, words);
      assert.equal(evident(words, home, VAN, VAN, 'meal-plan'), false, words);
      assert.equal(evident(words, home, VAN, undefined, VAN), false, words);
    }
  for (const words of [
    'Call the garage too.',
    'Then one pick.',
    'Rates at Loadhop too, just this once.',
    'Rates at Loadhop too for tomorrow.',
    'Rates at Loadhop too?',
    'That one is fine too.',
    'The garage is too slow.',
    'Rates at Loadhop too. Call the garage.',
    'Rates at Loadhop too. Tom is at the garage.',
  ])
    assert.equal(evident(words, 'task', VAN, VAN, VAN), false, words);
});

test('evident: words that keep something take nothing away', () => {
  assert.equal(takesRuleAway('Forget the rule about the diesel.'), true);
  assert.equal(takesRuleAway('Give me the answer in English.'), false);
  assert.equal(takesRuleAway('What do the rules say?'), false);
  assert.equal(takesAway('Forget the van hire task.'), true);
  assert.equal(takesAway('Never cancel a booking.'), false);
});
