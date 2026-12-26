import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { TASK_TOKENS } from '../../src/prompt/built-in-sources.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { blockOf, doubtLines } from '../../src/tasks/note.ts';
import { type TeachDay, decidesBy, proposal, teachDay } from '../support/teach-day.ts';
import { TRAVEL, made, typed } from './words.ts';

// What stands beside a message about tasks and rules has a size over which its run does not begin (TASK_TOKENS).

const HEAD = 'Notes from Xinu Bot, the task block. The rules of the owner for this job:\n';
const THINGS = ['tides', 'kites', 'maps', 'clocks', 'boats', 'lamps', 'wells', 'gates'];
/** A rule of nearly 300 characters, the longest that the note shows whole. */
const long = (thing: string): string =>
  `Never write about ${thing}${' or about anything that has to do with them'.repeat(6)}.`;
const DOUBTFUL = 'Reply to this kind of mail: always in French.';
const EXCEPT = 'except for the bottles that my aunt brings along at Easter';
/** A rule of more than 300 characters that ends with an exception. */
const RULE = `never propose a bottle ${'that was opened before or that somebody else has already turned down '.repeat(5)}${EXCEPT}`;

async function day(t: TestContext): Promise<TeachDay & { note(): string }> {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Wine', when: 'Whenever I ask for a wine' },
        sources: [{ label: 'Vinolog', name: 'Vinolog', site: null }],
        rules: [{ words: RULE, check: null }],
      }),
    chat: decidesBy((words) =>
      words.startsWith('Whenever') ? { as: 'task' } : words.startsWith('Never') ? { as: 'bot_rule' } : null,
    ),
  });
  return {
    ...d,
    /** The note beside the last message, as it went out. */
    note() {
      const texts = (d.chats().at(-1)?.blocks ?? []).flatMap((b) => b.text ?? []);
      return texts.findLast((x) => x.startsWith(HEAD))?.slice(HEAD.length) ?? '';
    },
  };
}
const tell = async (d: TeachDay, thread: string, words: string): Promise<void> =>
  assert.equal(await d.ask(thread, words), 'succeeded', `${words.slice(0, 60)}: ${d.said(thread).text}`);

test('note.room: six long rules and a sentence that may teach leave the message its answer (OWN-1)', async (t) => {
  assert.ok(long('tides').length > 270 && long('tides').length < 300);
  const d = await day(t);
  const thread = await d.thread();
  await tell(d, thread, 'How are you?');
  for (const thing of THINGS.slice(0, 6)) await tell(d, thread, long(thing));
  await tell(d, thread, DOUBTFUL);
  assert.equal(d.said(thread).text, 'All right.');
  const note = d.note();
  assert.ok(textTokens(note) <= TASK_TOKENS, `${textTokens(note)} tokens`);
  assert.ok(note.includes(DOUBTFUL), note);
  // The newest are there, and of the others it says that there are some.
  assert.ok(note.includes(long('lamps')), note);
  assert.ok(!note.includes(long('tides')), note);
  assert.match(note, /\n\d more of the owner's rules changed since this conversation began\./);
});

test('note.rules: a rule of a task is there to its last word, and the news make room for it (BO-31)', async (t) => {
  assert.ok(RULE.length > 350);
  const d = await day(t);
  const thread = await d.thread();
  await tell(d, thread, `Whenever I ask for a wine, check Vinolog; ${RULE}.`);
  assert.ok(d.task('wine')?.rules.some((r) => r.words.includes(EXCEPT)));
  const other = await d.thread();
  await tell(d, other, 'Wine for tonight, please.');
  assert.ok(d.note().includes(EXCEPT), d.note());

  for (const thing of THINGS.slice(0, 6)) await tell(d, other, long(thing));
  await tell(d, other, 'Wine for tomorrow, please.');
  assert.ok(d.note().includes(EXCEPT), d.note());
  assert.match(d.note(), /more of the owner's rules changed/);
  assert.ok(textTokens(d.note()) <= TASK_TOKENS);
});

test('note.news: of more changes than it shows it says how many there are (BO-32)', async (t) => {
  const d = await day(t);
  const [first, second] = [await d.thread(), await d.thread()];
  await tell(d, first, 'How are you?');
  for (const thing of THINGS) await tell(d, second, `Never write about ${thing}.`);
  await tell(d, first, 'And now?');
  assert.equal([...d.note().matchAll(/New rule of the owner, in force now/g)].length, 6);
  assert.match(d.note(), /\n2 more of the owner's rules changed since this conversation began\./);
});

test('note.doubts: with less room each part says what is left out of it', () => {
  const at = { start: 0, end: 9, words: 'Always so.' };
  const doubts = [1, 2, 3].map((n) => ({ ...at, n, messageId: 'msg_a' }));
  const more = [1, 2].map((n) => ({ ...at, n, messageId: 'msg_b' }));
  const tasks = ['ab', 'cd'].map((name) => ({ name, title: name.toUpperCase() }));
  const room = { names: 0, news: 0, sentences: 1, numbers: 3, changes: 1 };
  const all = doubtLines([...doubts, ...more], tasks, ['one', 'two'], room).join('\n');
  assert.match(all, /- sentence 1: "Always so\."\n(?!- )/);
  assert.match(all, /Decide the same way about: sentence 2, 3 of msg_a; sentence 1 of msg_b\./);
  assert.match(all, /\n1 more of their sentences may teach\./);
  assert.match(all, /Changed last: 1 = one and 1 more\./);
  assert.match(all, /Your tasks: 2, each among your skills\./);
  assert.match(doubtLines(doubts, []).join('\n'), /Your tasks: none yet\./);
});

test('note.values: twelve long values leave the note its room, each whole or by its name alone', () => {
  const { task } = made([typed(TRAVEL)]);
  const most = 600;
  const names = Array.from({ length: 12 }, (_, i) => `thing ${String.fromCharCode(97 + i)}`);
  for (const letter of ['m', '海']) {
    const inputs = names.map((name, i) => ({
      ...{ name, value: letter.repeat(i === 0 ? 5 : 189 + i) },
      from: i % 2 === 0 ? ('message' as const) : ('answer' as const),
    }));
    const note = blockOf(task, { inputs, missing: ['dates'] }, most);
    assert.ok(textTokens(note) <= most, `${textTokens(note)} tokens`);
    for (const { name, value } of inputs) {
      const line = `${name}: ${value} (from: `;
      assert.ok(note.includes(line) || !note.includes(`${name}: `), name);
      assert.ok(note.includes(name), name);
    }
    // The longest go first, and what is short stays with the rules.
    assert.ok(note.includes(`thing a: ${letter.repeat(5)} (from: message)`), note);
    assert.match(note, /too long to stand here[^\n]*thing l[^\n]*\(in the owner's answer\)/);
    for (const { words } of task.rules) assert.ok(note.includes(`Rule: ${words}`), note);
  }
  // Also with names that are as long as they may be, and with none of the values said.
  const long = names.map((n) => `${n} ${'名'.repeat(32)}`);
  const inputs = long.map((name) => ({ name, value: '海'.repeat(200), from: 'message' as const }));
  assert.ok(textTokens(blockOf(task, { inputs, missing: [] }, 400)) <= 400);
  assert.ok(textTokens(blockOf(task, { inputs: [], missing: long }, 400)) <= 400);
});
