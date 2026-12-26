import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Said,
  closest,
  isAboutModels,
  matches,
  names,
  read,
  readWish,
} from '../../src/model-control/words.ts';

const change = (o: Partial<Extract<Said, { kind: 'change' }>> = {}): Said => ({
  ...{ kind: 'change', scope: 'thread', role: 'talk', target: 'other', by: 'word', isCommand: false },
  ...o,
});

test('words: what the owner says about models in a talk, in the words they have for it', () => {
  const table: [string, Said][] = [
    ['Use the other model for everyone.', change({ scope: 'everyone' })],
    ['please switch to the other model', change()],
    ['Can you use a different model for all my bots?', change({ scope: 'everyone' })],
    ['Use the other model everywhere', change({ scope: 'everyone' })],
    ['Switch to Large 5 for this bot', change({ scope: 'bot', target: { name: 'large 5' }, by: 'form' })],
    ['Use large in this space please', change({ scope: 'space', target: { name: 'large' }, by: 'form' })],
    ['Use large', change({ target: { name: 'large' }, by: 'name' })],
    ['Use the large model', change({ target: { name: 'large' } })],
    [
      'Use the other model for background work for everyone',
      change({ scope: 'everyone', role: 'background' }),
    ],
    [
      'Use the large model for writing to other people',
      change({ role: 'write_out', target: { name: 'large' } }),
    ],
    ['Use large for pictures', change({ role: 'vision', target: { name: 'large' }, by: 'name' })],
    ['Always use second.', change({ scope: 'bot', target: { name: 'second' }, by: 'name' })],
    ['Always use second for this chat', change({ target: { name: 'second' }, by: 'form' })],
    ['Always use second here', change({ target: { name: 'second' }, by: 'form' })],
    ['Use large here', change({ target: { name: 'large' }, by: 'form' })],
    ['Always use second for everyone', change({ scope: 'everyone', target: { name: 'second' }, by: 'form' })],
    ['Change the model', change({ target: 'any' })],
    ['/model', change({ target: 'any', isCommand: true })],
    ['/model large for everyone', change({ scope: 'everyone', target: { name: 'large' }, isCommand: true })],
    ['Change the model to large', change({ target: { name: 'large' } })],
    ['Which model are you using?', { kind: 'which' }],
    ['Let the bot choose the model', change({ target: 'automatic' })],
    ['Use automatic', change({ target: 'automatic', by: 'form' })],
    ['Set the model to automatic for everyone', change({ scope: 'everyone', target: 'automatic' })],
    ['/model auto', change({ target: 'automatic', isCommand: true })],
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
    'Which model is this?',
    'Let the bot decide',
    'You choose',
    'Yes and also send the letter',
    'Use the other model\nand then write a poem',
    'x'.repeat(300),
    '',
  ])
    assert.equal(read(words), null, words);
});

test('words: a number or a word said of anything names no model, unless the model is what is spoken of', () => {
  const ALL = ['some-opus-5-6', 'quick-gemini-6', 'some-large-5-mini', 'large', 'o7'];
  const named = (sentence: string): string[] => {
    const said = read(sentence);
    if (said?.kind !== 'change' || typeof said.target !== 'object') return [];
    const { target, by } = said;
    return ALL.filter((model) => names({ name: target.name, by }, model));
  };
  for (const words of [
    ...['Change to 5', 'Move to 6', 'Use 5 for everyone', 'Switch to Tuesday', 'Use the other one'],
    ...['Switch to 5.6', 'Change to 5 6', 'Use the mini for everyone', 'Move to o', 'Use opus'],
    ...['Use opus and tell me the weather', 'Switch to opus and tell me the weather'],
  ])
    assert.deepEqual(named(words), [], words);
  assert.deepEqual(named('use Opus for everyone'), ['some-opus-5-6']);
  assert.deepEqual(named('switch to Gemini'), ['quick-gemini-6']);
  assert.deepEqual(named('Move to opus 5'), ['some-opus-5-6']);
  assert.deepEqual(named('/model 5'), ['some-opus-5-6', 'some-large-5-mini']);
  assert.deepEqual(named('Use the 5 model'), ['some-opus-5-6', 'some-large-5-mini']);
  assert.deepEqual(named('Switch to large'), ['large'], 'its whole name');
  assert.deepEqual(named('Use o7'), ['o7']);
});

test('words: a name fits when each part of it is a part of the model', () => {
  assert.equal(matches('large 5.6', 'some-large-5-6'), 'part');
  assert.equal(matches('some large 5.6', 'some-large-5-6'), 'whole');
  assert.equal(matches('larg', 'some-large-5-6'), null);
  assert.equal(matches('', 'some-large-5-6'), null);
  // Numbers are the version, in their order.
  assert.equal(matches('large 5', 'some-large-5-6'), 'part');
  assert.equal(matches('atlas-5.6', 'atlas-5-6'), 'whole');
  for (const [said, name] of [
    ...[['atlas-5.5', 'atlas-5-6'] as const, ['atlas-6.5', 'atlas-5-6'] as const],
    ...[['gpt-6.6', 'gpt-6.3'] as const, ['large 6', 'some-large-5-6'] as const],
  ])
    assert.equal(matches(said, name), null, said);
});

test('words: the closest is the whole name, then the very version, and without one all of a family', () => {
  const ALL = ['some-large-5', 'some-large-5-6', 'some-large-5-6-20260901', 'large-mini-4'];
  const of = (said: string): string[] =>
    closest(
      said,
      ALL.filter((m) => matches(said, m) !== null),
      (m) => m,
    );
  assert.deepEqual(of('large 5'), ['some-large-5']);
  assert.deepEqual(of('some-large-5-6'), ['some-large-5-6']);
  assert.deepEqual(of('large 5.6'), ['some-large-5-6', 'some-large-5-6-20260901']);
  assert.deepEqual(of('large'), ALL);
  assert.deepEqual(
    closest('large 5', ['some-large-5-6'], (m) => m),
    ['some-large-5-6'],
    'the only one',
  );
});

test('words: what a bot passes on is about a model for sure, however it is put', () => {
  const table: [string, Said | null][] = [
    [
      'switch to large for everyone',
      change({ scope: 'everyone', target: { name: 'large' }, isCommand: true }),
    ],
    ['large 5 for this bot', change({ scope: 'bot', target: { name: 'large 5' }, isCommand: true })],
    ['Switch to the other one', change({ isCommand: true })],
    ['use the other model\nfor writing', change({ role: 'write_out', isCommand: true })],
    ['change the model in this space', change({ scope: 'space', target: 'any', isCommand: true })],
    ['', null],
  ];
  for (const [wish, said] of table) assert.deepEqual(readWish(wish), said, wish);
});

test('words: a text is about models when it says so or has a word of the name of one', () => {
  const ALL = ['vendor-opus-5-6', 'quick-gemini-6', 'large'];
  for (const text of ['Which model?', 'Two MODELS, then.', 'Shall Opus do it?', 'opus-5-6 or not?'])
    assert.equal(isAboutModels(text, ALL), true, text);
  for (const text of ['Anything else?', 'A quick or a large one?', 'At 5 or at 6?', ''])
    assert.equal(isAboutModels(text, ALL), false, text);
});
