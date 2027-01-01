import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { holdsForGood } from '../../src/tasks/route/dictated.ts';
import { readMessage } from '../../src/tasks/route/read.ts';
import { type Said, announcedIn } from '../../src/tasks/teach/said.ts';
import { type Decides, askedToDecide, decidesBy, proposal, teachDay } from '../support/teach-day.ts';

const WINE: JsonObject = proposal({
  ...{ title: 'Wine', when: 'Whenever I ask for a wine' },
  sources: [{ label: 'Vinolog', name: 'Vinolog', site: null }],
});
const TEACHES = 'Whenever I ask for a wine, check Vinolog.';

/** A model that takes each sentence that it is asked about for what the words say. */
const believes: Decides = (words) =>
  /^undo/iu.test(words)
    ? { as: 'undo' }
    : /whenever/iu.test(words)
      ? { as: 'task' }
      : /always|never/iu.test(words)
        ? { as: 'bot_rule' }
        : null;
async function day(t: TestContext) {
  const d = await teachDay(t, { writes: () => WINE, chat: decidesBy(believes) });
  const rules = (): string => (d.file('bots/primary/corrections.md') ?? '').replace(/^#.*$/gmu, '').trim();
  return { d, rules, tell: (thread: string, words: string) => d.ask(thread, words) };
}

test('dictated.not_lost: a teaching after ordinary work, or after a word of what comes, is kept (TK-26)', async (t) => {
  const { d, rules, tell } = await day(t);
  for (const before of [
    ...['Forward the next invoice to Ida.', 'I will teach you something in my next message.'],
    'Read the next chapter.',
  ]) {
    const thread = await d.thread();
    await tell(thread, before);
    await tell(thread, TEACHES);
    assert.ok(d.task('wine') !== null, before);
    await tell(thread, 'Undo that.');
    assert.equal(d.task('wine'), null, before);
  }
  for (const words of [
    'Text my brother: I am late. Always answer in German.',
    'Reply to Tom: yes please. Never use emojis.',
    'Write to me in Dutch: always.',
  ]) {
    const [thread, before] = [await d.thread(), rules()];
    await tell(thread, words);
    assert.notEqual(rules(), before, words);
  }
  assert.doesNotMatch(rules(), /late|yes please/);
  // An undo is a word to the bot as well.
  const thread = await d.thread();
  await tell(thread, 'Never use slang.');
  const taught = rules();
  await tell(thread, 'Forward the next invoice to Ida.');
  await tell(thread, 'Undo the last rule.');
  assert.notEqual(rules(), taught);
  assert.doesNotMatch(rules(), /slang/);
});

test('dictated.not_lost: a text that was announced is kept only by a tap, and nothing of it is hidden', async (t) => {
  const { d, rules, tell } = await day(t);
  const thread = await d.thread();
  await tell(thread, 'Translate my next message into French.');
  await tell(thread, 'Always answer in German.');
  assert.equal(rules(), '');
  const card = d.question(thread);
  assert.match(card?.prompt ?? '', /Shall I keep this from now on\? "Always answer in German"/);
  await d.phone.answer(card?.id ?? '', { option: 'Keep it' });
  assert.match(rules(), /German/);
  // The model reads the words, and what was said before them.
  const asked = d.chats().map((s) => s.blocks.map((b) => b.text ?? '').join('\n'));
  assert.ok(asked.some((x) => x.includes('Sentence 1 may still be of that text')));

  // A message after an hour is a new one.
  await tell(thread, 'Translate my next message into French.');
  d.later(61 * 60_000);
  await tell(thread, 'Never use slang.');
  assert.match(rules(), /slang/);
});

test('dictated: the text itself teaches nothing, whoever takes it for more (R-529)', async (t) => {
  const { d, rules, tell } = await day(t);
  for (const words of [
    'Send Ida the following message. Always answer in German.',
    `Text my brother this message: ${TEACHES}`,
    'Text my brother: "I am late. Always answer in German."',
  ]) {
    const thread = await d.thread();
    await tell(thread, words);
    assert.deepEqual([rules(), d.task('wine'), d.question(thread)], ['', null, null], words);
  }
});

/** A teaching whose lasting word stands right after a colon: how something is to be done, and no text for anybody. */
const COLON_TEACHES = `Reply to this kind of mail: always in French.
Answer the neighbours: always friendly, never longer than two lines.
Post to the club page: never without a photo.
Reply to my landlord: from now on only in writing.
Write the weekly letter to the team: always with three points.
Send the bill to the bookkeeper: every time one arrives.
Message the sitter: always by noon.
Draft the notes for the choir: never in capitals.
Translate the menus for my guests: always into Welsh.
Forward the lab results to Ida: whenever they come.
Tell the kids at breakfast: always the weather first.`.split('\n');
/** Said to somebody else, in words that would be a rule for a bot. */
const CALLED_A_TEXT = `Send the neighbours this message: always shut the gate.
Write this sentence on the board: never run in the hall.
Reply to Ida with this message: always bring a coat.
Tell the kids the following: always wash your hands.
Text the sitter: "Always call before noon."`.split('\n');

test('dictated.not_lost: a lasting word right after a colon leaves it to the model, with that mark (TK-31)', () => {
  for (const words of COLON_TEACHES) {
    const { statements, doubts } = readMessage(words);
    assert.ok(
      statements.every((s) => !s.sure),
      words,
    );
    assert.deepEqual([doubts[0]?.start, doubts[0]?.mayBeText], [0, true], words);
  }
});

test('dictated.not_lost: no sentence with a lasting word is passed over by code and model alike (TK-31)', () => {
  const FRAMES = [
    '',
    'Text Ida: ',
    'Text Ida this message: ',
    'Reply to the club:\n\n',
    'Translate this:\n',
    'Ida: ',
  ];
  const LASTING = [
    'always',
    'never',
    'from now on',
    'whenever it rains',
    'every time',
    'by default',
    'jedes Mal',
  ];
  const REST = ['short and friendly', 'use the side door', 'mit Gruß', 'the blue one', 'ring twice'];
  const lost: string[] = [];
  for (const frame of FRAMES)
    for (const lasting of LASTING)
      for (const rest of REST)
        for (const said of [`${frame}${lasting} ${rest}.`, `${frame}${rest}, ${lasting}.`]) {
          assert.ok(holdsForGood(said), said);
          const { statements, doubts } = readMessage(said);
          if (statements.length === 0 && doubts.length === 0) lost.push(said);
        }
  assert.deepEqual(lost, []);
});

test('dictated.not_lost: the whole daemon keeps a teaching with a colon, and nothing of a text (TK-31)', async (t) => {
  const seen: string[] = [];
  const keeps = decidesBy(() => ({ as: 'bot_rule' }));
  const d = await teachDay(t, {
    chat: (s) => {
      for (const [, words] of askedToDecide(s)?.sentences ?? []) seen.push(words);
      return keeps(s);
    },
  });
  const rules = (): string => d.file('bots/primary/corrections.md') ?? '';
  for (const words of COLON_TEACHES.slice(0, 7)) {
    await d.ask(await d.thread(), words);
    assert.ok(seen.includes(words), `the model was not asked: ${words}`);
    assert.ok(rules().includes(words.slice(words.indexOf(':') + 2).replace(/\.$/u, '')), words);
  }
  await d.ask(await d.thread(), 'Answer these mails: always formal.');
  assert.match(rules(), /always formal/iu);
  const before = rules();
  for (const words of CALLED_A_TEXT) {
    const thread = await d.thread();
    await d.ask(thread, words);
    assert.ok(seen.includes(words), `nobody read: ${words}`);
    assert.deepEqual([rules(), d.question(thread)], [before, null], words);
  }
});

test('dictated.held: an announcement counts as one while the vault holds any part of it (ST-240)', () => {
  /** `[...]` marks what the vault has. */
  const of = (marked: string): Said => {
    const words = marked.replace(/\[[^\]]*\]/gu, '[vault: not read yet]');
    const items = [...words.matchAll(/\[[^\]]*\]/gu)].map((m) => ({
      ...{ start: m.index, end: m.index + m[0].length },
      ...{ item: 'one', title: 'not read yet' },
    }));
    return { messageId: 'msg_1', words, items, masked: [] };
  };
  for (const words of [
    'Translate my next message into French.',
    '[Translate my next message into French].',
    '[Translate] my next message into [French].',
    'Translate my next [message] into French.',
    '[Translate] the following into French.',
    'Thanks! [Translate my next message into French].',
  ])
    assert.equal(announcedIn(of(words), ['one']), 'sure', words);
  for (const words of [
    ...['My hulu one is [marigold].', 'The gate code is [4471], and the shed has [5512].'],
    'Find hotels in Porto under 120 euros. [Leave out these hotels: amber birch coral].',
  ])
    assert.equal(announcedIn(of(words), ['one']), null, words);
  // Once it is read, what stays in the vault is a value and announces nothing.
  assert.equal(announcedIn(of('[marigold].'), []), null);
});
