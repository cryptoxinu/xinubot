import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastWish, takesBack, wantsSecond } from '../../src/second-opinion/words.ts';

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

test('second.words_last: only the last request or withdrawal in the owner’s words counts', () => {
  for (const text of [
    'Is this fair? Get a second opinion. Never mind.',
    'Get a second opinion on the rent. Cancel the second opinion. Explain the fees.',
    'Ask another model; undo that! “Get a second opinion.”',
    'Ask another model. Stop.\n> Get a second opinion.',
    'Ask another model. Never mind. He wrote “Yes.\nGet a second opinion.\nToday.”',
    'Ask another model. Never mind. He wrote ‘I’m sure. Get a second opinion. Thanks.’',
    'Get a second opinion. She said “Yes.” Never mind.',
  ]) {
    assert.equal(wantsSecond(text), null, text);
    assert.equal(takesBack(text), false, text);
  }
  for (const text of [
    'Is this fair? Get a second opinion. Never mind. Ask another model.',
    'Never mind. Get a second opinion. Cancel the booking.',
    'Ask another model. She said "Wait. Never mind. Thanks."',
    'Ask another model. She said ‘Yes. Stop. Thanks.’',
    'Get a second opinion. The example is `No. Cancel. Thanks.`',
    'Get a second opinion.\n> Never mind.\n```\nStop.\n```',
  ])
    assert.equal(wantsSecond(text), 'inside', text);
});

test('second.withdrawn: polite or wrapped withdrawals supersede a request', () => {
  for (const withdrawal of [
    'Never\nmind.',
    'Please cancel the second opinion.',
    'Please, cancel\nthe second opinion.',
  ]) {
    assert.equal(takesBack(withdrawal), true, withdrawal);
    assert.equal(lastWish('Is this fair? Get a second opinion. ' + withdrawal), 'back');
    assert.equal(lastWish('Get a second opinion\n' + withdrawal + '\nExplain the fees.'), 'back');
    assert.equal(lastWish(withdrawal + ' Get a second opinion.'), 'inside');
  }
});

test('second.withdrawn_wrapped: the last line of a wrapped withdrawal is no request of its own', () => {
  for (const withdrawal of [
    'Please cancel the\nsecond opinion.',
    'No\nsecond opinion.',
    'Stop\nthe\nsecond opinion.',
    'Cancel the\r\nsecond opinion.',
    'Cancel the\nsecond opinion\nplease.',
  ]) {
    assert.equal(takesBack(withdrawal), true, withdrawal);
    assert.equal(lastWish(withdrawal), 'back', withdrawal);
    assert.equal(lastWish('Get a second opinion. ' + withdrawal), 'back', withdrawal);
    assert.equal(lastWish('Get a second opinion\n' + withdrawal + '\nExplain the fees.'), 'back', withdrawal);
    assert.equal(lastWish(withdrawal + '\nGet a second opinion.'), 'inside', withdrawal);
  }
  for (const text of [
    'Never mind\nGet a second opinion.',
    'Cancel the second opinion\nSecond opinion please',
    'Cancel the\nsecond opinion\nGet a second opinion',
    'Cancel the booking\nSecond opinion please',
    'Second opinion please\n> Cancel the\n> second opinion.',
    'Get a second opinion. She said “Cancel the\nsecond opinion.”',
  ])
    assert.equal(lastWish(text), 'inside', text);
});

test('second.withdrawn_symbols: an emoji or a mark beside a withdrawal does not defeat it', () => {
  for (const withdrawal of [
    'Please cancel the second opinion 🙏',
    'Please cancel the second opinion 🙏🏽!',
    'Cancel the second opinion \u2764\ufe0f',
    'Cancel the second opinion 🤷\u200d♀\ufe0f',
    'Cancel the second opinion please 🙏',
    '🙏 Please cancel the second opinion',
    'No second opinion …',
    'Please cancel the\nsecond opinion 🙏',
    'Never mind 🙂',
  ]) {
    assert.equal(takesBack(withdrawal), true, withdrawal);
    assert.equal(lastWish('Get a second opinion. ' + withdrawal), 'back', withdrawal);
    assert.equal(lastWish(withdrawal + '\nGet a second opinion.'), 'inside', withdrawal);
  }
  for (const text of ['🙏', 'Cancel the booking 🙏', '“Never mind 🙏”']) {
    assert.equal(takesBack(text), false, text);
    assert.equal(lastWish('Get a second opinion. ' + text), 'inside', text);
  }
});

test('second.words_steered: a withdrawal differs from steering that says nothing about the wish', () => {
  for (const text of ['Never\nmind.', 'Include fees. Never mind.', 'Cancel the second opinion. Explain why.'])
    assert.equal(lastWish(text), 'back', text);
  for (const text of ['“Never mind.”', '> Cancel', '`Undo`', 'Include fees. Cancel the booking.']) {
    assert.equal(lastWish(text), null, text);
    assert.equal(takesBack(text), false, text);
  }
});

test('second.words_back: a short word takes it back, and an answer to the bot does not', () => {
  for (const text of ['Stop', 'cancel', 'Never mind.', 'never mind please', 'Undo', 'Don’t', 'Forget it!'])
    assert.equal(takesBack(text), true, text);
  for (const text of ['No', 'Yes', 'Stop the washing machine', 'Cancel the booking', ''])
    assert.equal(takesBack(text), false, text);
});
