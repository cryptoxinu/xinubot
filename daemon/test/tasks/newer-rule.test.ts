import assert from 'node:assert/strict';
import { test } from 'node:test';
import { takesThePlaceOf } from '../../src/tasks/teach/matter.ts';
import { decidesBy, teachDay } from '../support/teach-day.ts';

test('rule.matter: one language, one length, one form of address, and whatever is said with a condition stays', () => {
  for (const [newer, older] of [
    ['Answer in English from now on.', 'Always answer in German.'],
    ['Never answer in German.', 'Always reply to me in German.'],
    ['Always write in German.', 'Never write in German.'],
    ['Always be brief.', 'From now on answer in detail.'],
    ['Keep your answers long from now on.', 'Keep your answers short from now on.'],
    ['Be informal from now on.', 'Always be formal with me.'],
    ['Call me Ida from now on.', 'Always call me Captain.'],
    ['All of you, always answer in Spanish.', 'All bots should always answer in German.'],
  ] as const)
    assert.ok(takesThePlaceOf(newer, older), `${newer} / ${older}`);
  for (const [newer, older] of [
    ['Answer in English from now on.', 'Always answer in German when I write from work.'],
    ['Never answer in French.', 'Always answer in German.'],
    ['Never answer in French.', 'Never answer in German.'],
    ['Always answer in short sentences.', 'Always answer in German.'],
    ['Never use emojis.', 'Never use slang.'],
    ['Answer mails from Tom in English from now on.', 'Always answer in German.'],
    ['Always answer in German.', 'Always answer in German.'],
  ] as const)
    assert.equal(takesThePlaceOf(newer, older), false, `${newer} / ${older}`);
});

test('rule.matter: the newer rule stands alone, says what it ended, and one undo brings the older one back', async (t) => {
  const d = await teachDay(t, { chat: decidesBy(() => ({ as: 'bot_rule' })) });
  const thread = await d.thread();
  const rules = (): string => d.file('bots/primary/corrections.md') ?? '';
  await d.ask(thread, 'Never use emojis.');
  await d.ask(thread, 'Always answer in German.');
  await d.ask(thread, 'Answer in English from now on.');
  assert.match(rules(), /Never use emojis/);
  assert.match(rules(), /Answer in English/);
  assert.doesNotMatch(rules(), /German/);
  assert.match(d.said(thread).text, /English[^]*This holds no more: "Always answer in German"\./);
  await d.ask(thread, 'Undo that.');
  assert.match(rules(), /Always answer in German/);
  assert.doesNotMatch(rules(), /English/);

  // Said to all of them, it ends what this one was told alone.
  await d.ask(thread, 'All of you, always answer in Spanish.');
  assert.match(d.file('owner/STANDING.md') ?? '', /Spanish/);
  assert.doesNotMatch(rules(), /German/);
  await d.ask(thread, 'Undo that.');
  assert.match(rules(), /German/);
  assert.doesNotMatch(d.file('owner/STANDING.md') ?? '', /Spanish/);
});
