import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handWords } from '../../src/update/hand-words.ts';

const none = { edits: [], lies: [], id: '7', first: 'personal' };
const found = { waits: [], unusable: [], git: [] };
const spacesOf = (path: string): string[] | null => (path.startsWith('work/') ? ['work'] : null);

test('R-542: what was changed by hand is named in a chat that may show the name, and nothing is said of nothing', () => {
  assert.equal(handWords({ ...none, found }, spacesOf).size, 0);
  assert.equal(handWords({ ...none, found: null }, spacesOf).size, 0);
  const waits = ['a', 'b', 'c', 'd', 'e', 'f', 'work/x'];
  assert.deepEqual(
    [...handWords({ ...none, edits: ['rules.yaml'], found: { ...found, waits } }, spacesOf)],
    [
      [
        'personal',
        'You had changed rules/rules.yaml, a, b, c, d, 2 more and something whose name does not belong in this chat by hand. That waits for your answer again.',
      ],
      ['work', 'You had changed work/x by hand. That waits for your answer again.'],
    ],
  );
});

test('R-542: what lies aside is named with the place where it lies', () => {
  const texts = handWords(
    {
      ...{ ...none, lies: ['grants.yaml'] },
      found: { ...found, unusable: ['b'], git: ['commits', 'a stash'], unread: true },
    },
    spacesOf,
  );
  const text = texts.get('personal') ?? '';
  for (const part of [
    'What stood in b cannot be used, so it lies aside.',
    'If you had changed rules/grants.yaml by hand, that lies aside',
    'What you made with git in home/ lies aside too: commits and a stash.',
    'you may have changed more by hand than this says.',
    'in previous/aside/7/home, inside the folder of your data.',
  ])
    assert.ok(text.includes(part), text);
  assert.equal(texts.size, 1);
});
