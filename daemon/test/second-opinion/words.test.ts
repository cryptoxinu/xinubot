import assert from 'node:assert/strict';
import { test } from 'node:test';
import { takesBack, wantsSecond } from '../../src/second-opinion/words.ts';

const ALONE = [
  ...['Get a second opinion', 'get a second opinion.', 'Second opinion please', 'A second opinion, please!'],
  ...['Can you get me a second opinion on this?', 'I’d like a second opinion', 'Please ask another model'],
  ...['Get a second opinion from another model', 'Get a second opinion on that from a different company'],
  ...['Ask another AI too', 'What would another model say?', 'What does another model think about this?'],
  ...[
    'Ok, now give me a second opinion on your answer',
    'Ask another model what it thinks',
    'Now get another second opinion',
  ],
];
const INSIDE = [
  'Is 900 a fair rent for this flat? Get a second opinion.',
  'Is 900 a fair rent for this flat?\nAsk another model too',
  'Get a second opinion on whether I should sell the car',
  'Please get a second opinion: is this contract fair?',
  'What is the best tent for snow, and ask another model as well',
  'Get a second opinion. Is this contract fair?',
];
const NEITHER = [
  'Should I get a second opinion?',
  'Should I get a second opinion from a doctor about my knee?',
  'Get a second opinion from a doctor',
  'Find a second opinion on my knee from another doctor in Graz',
  'My doctor told me to get a second opinion',
  'What does “get a second opinion” mean?',
  'He wrote "Get a second opinion." What did he mean?',
  '> Get a second opinion.\nWhat do I answer?',
  'Write a mail to Eva and ask for a second opinion',
  'Which model of the camera is another one that I could buy?',
  'Compare the two models for me',
  '',
];

test('second.words: the wish counts alone or as a sentence of its own, and a question about one is a question', () => {
  for (const text of ALONE) assert.equal(wantsSecond(text), 'alone', text);
  for (const text of INSIDE) assert.equal(wantsSecond(text), 'inside', text);
  for (const text of NEITHER) assert.equal(wantsSecond(text), null, text);
});

test('second.words_back: a short word takes it back, and an answer to the bot does not', () => {
  for (const text of ['Stop', 'cancel', 'Never mind.', 'never mind please', 'Undo', 'Don’t', 'Forget it!'])
    assert.equal(takesBack(text), true, text);
  for (const text of ['No', 'Yes', 'Stop the washing machine', 'Cancel the booking', ''])
    assert.equal(takesBack(text), false, text);
});
