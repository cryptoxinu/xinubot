import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Said, matches, read } from '../../src/model-control/words.ts';

const change = (o: Partial<Extract<Said, { kind: 'change' }>> = {}): Said => ({
  ...{ kind: 'change', scope: 'thread', role: 'talk', target: 'other', onlyName: false },
  ...o,
});

test('words: what the owner says about models in a talk, in the words they have for it', () => {
  const table: [string, Said][] = [
    ['Use the other model for everyone.', change({ scope: 'everyone' })],
    ['please switch to the other model', change()],
    ['Can you use a different model for all my bots?', change({ scope: 'everyone' })],
    ['Use the other model everywhere', change({ scope: 'everyone' })],
    ['Switch to Large 5 for this bot', change({ scope: 'bot', target: { name: 'large 5' } })],
    ['Use large in this space please', change({ scope: 'space', target: { name: 'large' } })],
    ['Use large', change({ target: { name: 'large' }, onlyName: true })],
    ['Use the large model', change({ target: { name: 'large' } })],
    [
      'Use the other model for background work for everyone',
      change({ scope: 'everyone', role: 'background' }),
    ],
    [
      'Use the large model for writing to other people',
      change({ role: 'write_out', target: { name: 'large' } }),
    ],
    ['Use large for pictures', change({ role: 'vision', target: { name: 'large' }, onlyName: true })],
    ['Change the model', change({ target: 'any' })],
    ['/model', change({ target: 'any' })],
    ['/model large for everyone', change({ scope: 'everyone', target: { name: 'large' } })],
    ['Which model is this?', { kind: 'which' }],
    ['Yes, please', { kind: 'yes' }],
    ['no', { kind: 'no' }],
    ['Take it back.', { kind: 'undo', named: false }],
    ['Undo the model change', { kind: 'undo', named: true }],
  ];
  for (const [words, said] of table) assert.deepEqual(read(words), said, words);
});

test('words: what is about something else goes to the model', () => {
  for (const words of [
    'What do you think about the other model?',
    'Tell everyone to use the other door',
    'Which model of phone should I buy?',
    'Yes and also send the letter',
    'Use the other model\nand then write a poem',
    'x'.repeat(300),
    '',
  ])
    assert.equal(read(words), null, words);
});

test('words: a name fits when each part of it is a part of the model', () => {
  assert.equal(matches('large 5.6', 'some-large-5-6'), 'part');
  assert.equal(matches('some large 5.6', 'some-large-5-6'), 'whole');
  assert.equal(matches('larg', 'some-large-5-6'), null);
  assert.equal(matches('', 'some-large-5-6'), null);
});
