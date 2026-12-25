import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { readSentence, readWords } from '../../src/tasks/route/read.ts';
import type { Home } from '../../src/tasks/schema/types.ts';

const SETS = join(import.meta.dirname, '../../../evals/tasks-routing');
const TASKS = [{ name: 'trip-search', title: 'Trip search' }];
type Line = string | { say: string; after: boolean };
const sentences = (set: string) =>
  Object.entries(parse(readFileSync(join(SETS, `${set}.yaml`), 'utf8')) as Record<string, Line[]>).flatMap(
    ([home, lines]) =>
      lines.map((l) => ({ home, ...(typeof l === 'string' ? { say: l, after: false } : l) })),
  );
const read = (s: { say: string; after: boolean }) =>
  readSentence(s.say, { tasks: TASKS, recent: s.after ? 'trip-search' : null });

const SET_NAMES = ['sentences', 'sentences-2', 'sentences-3', 'sentences-4'];

describe('route-homes', () => {
  for (const set of SET_NAMES)
    it(`gives at least 95 of 100 sentences of ${set} their home`, () => {
      const all = sentences(set);
      const wrong = all.filter((s) => (read(s).home ?? 'none') !== s.home);
      assert.ok(wrong.length / all.length <= 0.05, wrong.map((s) => s.say).join('\n'));
    });

  it('sends what removes, renames or takes back to the home of what it touches', () => {
    const all = sentences('acts');
    assert.ok(all.length > 25);
    for (const s of all) assert.equal(read(s).home ?? 'none', s.home, s.say);
    for (const s of all) assert.equal(read(s).act !== undefined, s.home !== 'none', s.say);
    const of = (say: string, last: Home | null = 'task') =>
      readSentence(say, { tasks: TASKS, recent: 'trip-search', last });
    // A file can have that name too. With the word "task" there is nothing else that it can be (R-529).
    for (const [say, sure] of [
      ['Rename the trip search to Travel.', false],
      ['Rename the trip search task to Travel.', true],
    ] as const)
      assert.deepEqual(of(say), { home: 'task', act: 'rename', sure, task: 'trip-search', to: 'travel' });
    // What was last a rule of the bot is what "that" means.
    assert.deepEqual(
      [of('Undo that.', 'bot_rule').home, of('Undo that.', 'bot_rule').act],
      ['bot_rule', 'undo'],
    );
    // "Forget that" can mean a thing that was only talked of, so the words alone do not decide.
    assert.equal(of('Forget that.').sure, false);
  });

  it('puts no sentence that names a moment of asking into memory', () => {
    const asking = SET_NAMES.flatMap(sentences).filter((s) => s.home === 'task');
    assert.ok(asking.length > 100);
    const kept = asking.filter((s) => read(s).home === 'memory').map((s) => s.say);
    assert.deepEqual(kept, []);
  });

  it('says memory where a taste could be a rule', () => {
    for (const say of ['I like it when hotels have a gym.', 'Whenever I travel, I like a window seat.'])
      assert.equal(readSentence(say).home, 'memory');
  });

  it('names the task that a rule is for', () => {
    const tasks = [...TASKS, { name: 'car-search', title: 'Car search' }];
    const around = { tasks, recent: 'trip-search' };
    assert.deepEqual(readSentence('In the car search, never take Rondo.', around), {
      ...{ home: 'task_rule', sure: false, task: 'car-search' },
    });
    assert.equal(readSentence('Always skip basic economy.', around).task, 'trip-search');
    assert.equal(readSentence('Never use emojis.', around).home, 'bot_rule');
  });

  it('takes what the note of a task is told as meant for that task', () => {
    const tasks = [...TASKS, { name: 'car-search', title: 'Car search' }];
    const read = (say: string) =>
      readWords(`Change Trip search: ${say}`, { tasks, recent: 'car-search' }).map((s) => [
        ...[s.home, s.task, s.act, s.sure],
        `Change Trip search: ${say}`.slice(s.start, s.end),
      ]);
    for (const say of ['Skip basic economy.', 'I like aisle seats.', 'Only direct flights.'])
      assert.deepEqual(read(say), [['task_rule', 'trip-search', undefined, true, say]]);
    assert.deepEqual(read('Call it Holiday.'), [['task', 'trip-search', 'rename', true, 'Call it Holiday.']]);
    assert.deepEqual(read('My Hertz code is 1884402.')[0]?.[0], 'vault');
    for (const say of ['How often did you use it?', 'Thanks!']) assert.deepEqual(read(say), []);
    // The same words without "change" ask for the task.
    assert.deepEqual(readWords('Trip search: Lisbon, 12 to 19 March', { tasks }), []);
  });

  it('gives each statement of a message one home, and what tells how to do a task belongs to it', () => {
    const task =
      'Whenever I ask for travel, look at Farefinch. Then compare the cars at Rondo. Never book anything.';
    const words = `${task} My Hertz company code is 1884402. I like aisle seats. All of you, always answer in English.`;
    const found = readWords(words);
    assert.deepEqual(
      found.map((s) => s.home),
      ['task', 'vault', 'memory', 'all_bots_rule'],
    );
    assert.equal(words.slice(found[0]?.start, found[0]?.end), task);
    found.forEach((s, n) => assert.ok(s.start >= (found[n - 1]?.end ?? 0), 'no two share a character'));
  });

  it('makes two tasks of two jobs in one message, and one of a job with its steps', () => {
    const two = 'Whenever I ask for a trip, check Kestrel. Whenever I ask for a meal, check Ladle.';
    assert.deepEqual(
      readWords(two).map((s) => [s.home, two.slice(s.start, s.end)]),
      [
        ['task', 'Whenever I ask for a trip, check Kestrel.'],
        ['task', 'Whenever I ask for a meal, check Ladle.'],
      ],
    );
    assert.equal(readWords('Whenever I ask for a trip, check Kestrel. Then compare them.').length, 1);
  });

  it('keeps nothing of a question, a request for once and small talk', () => {
    assert.deepEqual(readWords("What's the weather? Find me a flight to Lisbon. Thanks!"), []);
  });
});
