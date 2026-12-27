import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COURTESIES, lastWish, takesBack, wantsSecond } from '../../src/second-opinion/words.ts';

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

// -- Every courtesy around a request, and the same ones around a withdrawal

const { before, asking, bitten, after } = COURTESIES;
/** What stands between two words, one after the other. */
const BREAKS = [' ', '\n', '\r\n', ' \n ', '\n\n'];
/** How often each break is used must not depend on how long a list is, so the place moves on by a number of its own. */
function* wrapped(text: string, from: number): Generator<string> {
  const words = text.split(' ');
  const at = 1 + (from % (words.length - 1));
  const gap = BREAKS[from % BREAKS.length] ?? ' ';
  yield words.slice(0, at).join(' ') + gap + words.slice(at).join(' ');
}
function* everyBreak(text: string): Generator<string> {
  const words = text.split(' ');
  for (const gap of BREAKS.slice(1)) {
    for (let at = 1; at < words.length; at++)
      yield words.slice(0, at).join(' ') + gap + words.slice(at).join(' ');
    yield words.join(gap);
  }
}
const joined = (...parts: string[]): string => parts.filter((x) => x !== '').join(' ');
/** The first texts of which something else is said. */
const wrong = (texts: Iterable<string>, isRight: (text: string) => boolean): string[] => {
  const found: string[] = [];
  for (const text of texts) if (!isRight(text) && found.push(JSON.stringify(text)) === 20) break;
  return found;
};
const buysNothing = (text: string): boolean =>
  lastWish(text) === 'back' && takesBack(text) && wantsSecond(text) === null;

const ENGLISH = [
  ...[
    'cancel the second opinion',
    'stop the second opinion',
    'drop that second opinion',
    'skip the second opinion',
  ],
  ...['forget about the second opinion', "don't get a second opinion", 'no second opinion'],
];
const GERMAN = ['die zweite Meinung abbrechen', 'die zweite Meinung stornieren', 'keine zweite Meinung'];

test('second.courtesies: "Please cancel the / second opinion, thanks." is no request, however it is wrapped', () => {
  for (const text of [
    'Please cancel the\nsecond opinion, thanks.',
    'Please cancel the\nsecond opinion, thank you very much!',
    'Could you please cancel the\nsecond opinion now, thanks a lot',
    'Bitte brich die\nzweite Meinung ab, danke.',
  ]) {
    assert.equal(wantsSecond(text), null, text);
    assert.equal(lastWish(text), 'back', text);
    assert.equal(takesBack(text), true, text);
    assert.equal(lastWish('Is this fair? Get a second opinion. ' + text), 'back', text);
  }
});

test('second.courtesies: whatever a request may be wrapped in, a withdrawal may be as well', () => {
  const all = function* (cores: readonly string[], asks: readonly string[]): Generator<string> {
    let n = 0;
    for (const first of ['', ...before])
      for (const ask of ['', ...asks])
        for (const last of ['', ...after]) {
          const core = cores[n % cores.length] ?? '';
          const comma = n % 2 === 0 && last !== '' ? ',' : '';
          yield* wrapped(joined(first, ask, core + comma, last) + (n % 3 === 0 ? '.' : ''), n++);
        }
  };
  assert.deepEqual(wrong(all(ENGLISH, asking), buysNothing), []);
  assert.deepEqual(wrong(all(GERMAN, bitten), buysNothing), []);
  // The same words around a request leave it one, so the lists above are those that a request reads.
  const requests = function* (): Generator<string> {
    for (const first of ['', ...before])
      for (const ask of ['', ...asking])
        for (const last of ['', ...after]) yield joined(first, ask, 'get a second opinion', last);
  };
  assert.deepEqual(
    wrong(requests(), (text) => wantsSecond(text) === 'alone'),
    [],
  );
});

test('second.courtesies: a break at any place, and an earlier wish, change nothing', () => {
  const texts = function* (): Generator<string> {
    for (const core of [...ENGLISH, ...GERMAN]) {
      for (const first of ['', ...before]) yield* everyBreak(joined(first, core));
      for (const last of after) yield* everyBreak(`${core}, ${last}.`);
      yield* everyBreak(`Please ${core}, thanks.`);
    }
  };
  assert.deepEqual(wrong(texts(), buysNothing), []);
  assert.deepEqual(
    wrong(
      texts(),
      (text) =>
        lastWish('Is this fair? Get a second opinion. ' + text) === 'back' &&
        lastWish('Get a second opinion\n' + text) === 'back',
    ),
    [],
  );
});

test('second.either: a sentence that can be read both ways buys nothing', () => {
  for (const text of [
    "Please don't\nget a second opinion",
    'Please do not\nget a second opinion, thanks',
    'I never want to\nget a second opinion',
    'Get a second opinion? No, thanks.',
    'Get a second opinion on the rent, no, never mind',
    'Cancel that second opinion, it costs too much',
    'Cancel that second opinion because I have decided',
    'A second opinion\nis not needed',
    'A second opinion\nis no longer needed, thanks',
    'The second opinion\nis cancelled',
    'No need to\nask another model',
    "Let's not\nask another model, please",
    'Do not wait and ask another model',
    'Eine zweite Meinung\nist nicht nötig',
    'Hol bitte keine\nzweite Meinung',
  ])
    assert.equal(wantsSecond(text), null, text);
});
