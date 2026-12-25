import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Decides, decidesBy, proposal, teachDay } from '../support/teach-day.ts';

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
    `Text my brother: ${TEACHES}`,
    'Text my brother: "I am late. Always answer in German."',
  ]) {
    const thread = await d.thread();
    await tell(thread, words);
    assert.deepEqual([rules(), d.task('wine'), d.question(thread)], ['', null, null], words);
  }
});
