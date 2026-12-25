import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type UndoAround, saysUndo } from '../../src/tasks/teach/undoing.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { askedToDecide, calls, decidesBy, proposal, teachDay } from '../support/teach-day.ts';

type Changes = NonNullable<UndoAround['changes']>;
const TWO_RULES: Changes = [
  { kind: 'rule', about: 'Answer in Portuguese' },
  { kind: 'rule', about: 'Give every price in pounds' },
];
const VALUE_AND_TASK: Changes = [
  { kind: 'value', about: 'password code login shelfware.example' },
  { kind: 'task', about: 'Book hunt Marlowe Books' },
];
/** What the owner says right after both changes, and which of them it is of. None: all of them. */
const NAMES_ONE: [string, Changes, number[]][] = [
  ['Take back the one about Portuguese.', TWO_RULES, [0]],
  ['Drop the Portuguese rule again.', TWO_RULES, [0]],
  ['No pounds after all, undo that rule.', TWO_RULES, [1]],
  ['I changed my mind about the prices, take that back.', TWO_RULES, [1]],
  ['Undo the second rule.', TWO_RULES, [1]],
  ['Undo the first one.', TWO_RULES, [0]],
  ['Undo the last rule.', TWO_RULES, [1]],
  // "That rule" is one of them, and the last (TK-39).
  ['Undo that rule.', TWO_RULES, [1]],
  ['Undo the rules.', TWO_RULES, []],
  ['Undo both rules.', TWO_RULES, []],
  ['Take all of that back.', TWO_RULES, []],
  ['Undo both.', TWO_RULES, []],
  ['Roll that back.', TWO_RULES, []],
  ['Undo the login.', VALUE_AND_TASK, [0]],
  ['Bring the old password back.', VALUE_AND_TASK, [0]],
  ['Undo the bit with Marlowe.', VALUE_AND_TASK, [1]],
  ['Undo the change of the task.', VALUE_AND_TASK, [1]],
  ['Undo everything.', VALUE_AND_TASK, []],
];
/** Said when other talk lies between, so each can be of anything in the room. */
const CAN_BE_OF_ANYTHING = `Switch it on again.
Throw it out.
Bring that one back here.
Take this one away.
I want that back.
Restore the old one.
Put it back.
Take it off.
Get rid of it.
Go back to the previous one.
Forget it.
Revert that.
I need the old one back.
Leave it the way it was.
Change that back.
Drop this.`.split('\n');
const NAMES_WHAT_WAS_TAUGHT = `Take back the last rule.
Undo what I taught you.
Forget the rule about Portuguese.
Undo the Portuguese one.
Take that rule back.
Undo the last thing you learnt.`.split('\n');

test('undo.which: words that name one change are of that one, and words that only point are of all (TK-30)', () => {
  for (const [words, changes, of] of NAMES_ONE)
    assert.deepEqual(saysUndo(words, { changes, isFresh: true }), { says: 'yes', of }, words);
});

test('undo.which: once something else was said, only a word for what was taught makes it an undo (TK-30)', () => {
  const changes = TWO_RULES.slice(0, 1);
  for (const words of CAN_BE_OF_ANYTHING) assert.notEqual(saysUndo(words, { changes }).says, 'yes', words);
  for (const words of NAMES_WHAT_WAS_TAUGHT) assert.equal(saysUndo(words, { changes }).says, 'yes', words);
});

const HUNT: JsonObject = proposal({
  ...{ title: 'Book hunt', when: 'Whenever I ask for a book' },
  sources: [{ label: 'shelfware.example', name: 'shelfware.example', site: 'shelfware.example' }],
  steps: [{ words: 'compare them', source: null }],
});
const TEACHES_TWO = 'Always answer in Portuguese. Never give a price in pounds.';

/** A model that keeps what is taught, and calls the undo of each sentence that `undoes` has, with that change. */
async function day(t: TestContext, undoes: Record<string, number | null>) {
  const asked: string[] = [];
  const decides = decidesBy((words) =>
    /also/u.test(words)
      ? { as: 'task_rule', task: 'book-hunt' }
      : /whenever/iu.test(words)
        ? { as: 'task' }
        : /^(?:always|never)/iu.test(words)
          ? { as: 'bot_rule' }
          : /^undo/iu.test(words)
            ? { as: 'undo' }
            : null,
  );
  const chat = (seen: Seen): Turn => {
    const sentences = askedToDecide(seen);
    const [said] = sentences?.sentences ?? [];
    const change = undoes[said?.[1] ?? ''];
    if (
      said === undefined ||
      change === undefined ||
      (seen.blocks.at(-1)?.body ?? '').includes('tool_result')
    )
      return decides(seen);
    asked.push(seen.blocks.map((b) => b.text ?? '').join('\n'));
    const args = { messageIds: [sentences?.id ?? ''], sentence: said[0], as: 'undo' };
    return calls('tool_call', {
      ...{ op: 'call', name: 'skill', operation: 'teach' },
      args: change === null ? args : { ...args, change },
    });
  };
  const d = await teachDay(t, { writes: () => HUNT, chat });
  const rules = (): string => d.file('bots/primary/corrections.md') ?? '';
  return { d, asked, rules, thread: await d.thread() };
}

test('undo.which: of two rules that one answer taught, the one that is named goes and the other stays (TK-30)', async (t) => {
  const { d, rules, thread } = await day(t, {});
  await d.ask(thread, TEACHES_TWO);
  assert.match(rules(), /Portuguese[^]*pounds/);
  await d.ask(thread, 'Undo the Portuguese rule.');
  assert.doesNotMatch(rules(), /Portuguese/);
  assert.match(rules(), /pounds/);
  // The answer says what holds no more, and not only that something was done.
  assert.match(d.said(thread).text, /Portuguese/);
  assert.doesNotMatch(d.said(thread).text, /pounds/);

  // Nothing named: both, and both are said.
  const next = await d.thread();
  await d.ask(next, 'Always sign with a K. Never write in capitals.');
  await d.ask(next, 'Undo that.');
  assert.doesNotMatch(rules(), /sign with a K|capitals/);
  for (const said of [/sign with a K/, /capitals/]) assert.match(d.said(next).text, said);
  assert.match(rules(), /pounds/);
});

test('undo.which: words that no list has reach the model with the changes, and it says which one (TK-30)', async (t) => {
  const odd = 'Hm, on second thoughts English is fine.';
  const { d, asked, rules, thread } = await day(t, { [odd.replace(/\.$/u, '')]: 1, [odd]: 1 });
  await d.ask(thread, TEACHES_TWO);
  await d.ask(thread, odd);
  assert.equal(asked.length, 1, 'the model is asked');
  assert.match(asked[0] ?? '', /Changed last: 1 = [^;]*Portuguese[^;]*; 2 = [^;]*pounds/);
  // Whatever the model makes of it, the rule about pounds is not touched, and nothing goes without his word.
  assert.match(rules(), /pounds/);
});

test('undo.which: a password and a task changed together, and each is taken back by itself (TK-30)', async (t) => {
  const { d, thread } = await day(t, {});
  const [OLD, NEW] = ['gooseberry41', 'elderflower62'];
  const version = () =>
    Number(d.rows("SELECT version FROM vault_items WHERE state <> 'removed'")[0]?.['version']);
  const steps = (): string => JSON.stringify(d.task('book-hunt'));
  await d.ask(
    thread,
    `Whenever I ask for a book, log into shelfware.example with the password ${OLD}, then compare them.`,
  );
  const first = version();
  const both = `Change Book hunt: the password is now ${NEW} and also look at Marlowe Books.`;
  await d.ask(thread, both);
  assert.equal(version(), first + 1);
  assert.match(steps(), /Marlowe/);
  await d.ask(thread, 'Undo the Marlowe part.');
  assert.doesNotMatch(steps(), /Marlowe/);
  assert.equal(version(), first + 1, 'the new password stays');

  await d.ask(thread, both.replace(NEW, 'rhubarb8317'));
  const second = version();
  assert.match(steps(), /Marlowe/);
  await d.ask(thread, 'Undo the password.');
  assert.notEqual(version(), second);
  assert.match(steps(), /Marlowe/, 'the new place stays');
});

test('undo.which: after other talk "turn it back on" takes no rule away, whoever calls the undo (TK-30)', async (t) => {
  const words = ['Turn it back on', 'Throw it out'];
  const { d, rules, thread } = await day(
    t,
    Object.fromEntries(words.flatMap((w) => [w, `${w}.`].map((x) => [x, null]))),
  );
  await d.ask(thread, 'Always answer in Portuguese.');
  await d.ask(thread, 'The heating is too warm today.');
  await d.ask(thread, 'I left my jacket in the hall.');
  for (const w of words) {
    await d.ask(thread, `${w}.`);
    assert.match(rules(), /Portuguese/, w);
  }
  await d.ask(thread, 'Undo the rule about Portuguese.');
  assert.doesNotMatch(rules(), /Portuguese/);
});
