import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemWords } from '../../src/policy/item-words.ts';

test('policy.words: every kind of rule has a sentence, and an odd one still says what it is', () => {
  const cases: [string, string, Parameters<typeof itemWords>[2], string][] = [
    ['limit', 'month', { ceilingMicro: 100_000_000 }, 'In a month, all together: at most $100.00'],
    [
      'limit',
      'automation:primary/morning-news',
      { ceilingMicro: 500_000 },
      'In a day, morning news: at most $0.50',
    ],
    ['limit', 'day', 'odd', 'In a day, all together: at most an amount that cannot be read'],
    ['thing_setting', '*/work/mail.send', 'always_ask', 'Every bot in work, mail, send: always asks you'],
    ['thing_setting', 'ada/*/shell.*', 'block', 'Ada, shell: never'],
    ['thing_setting', 'mac_approval_on_host', 'allow', 'This Mac may approve too'],
    ['bot_permission', 'ada.mode', 'read_only', 'Ada only looks things up'],
    ['bot_permission', 'ada.spaces', ['work', 'personal'], 'Ada works in work, personal'],
    ['bot_permission', 'ada.tools.allow', [], 'Ada may use no tool'],
    [
      ...['provider_entry', 'work/openai'],
      { trains: 'unknown', models: [{ model: 'gpt' }] },
      'Work may use openai (gpt). Nothing private goes there',
    ] as unknown as [string, string, null, string],
    ['text_rule', 'r1', 'Ask before a mail to a client', 'Ask before a mail to a client'],
    ['of_a_later_lane', 'some_key', { a: 1 }, 'Some key'],
  ];
  for (const [kind, key, value, words] of cases) assert.equal(itemWords(kind, key, value), words);
});
