import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COURTESIES,
  type Wish,
  lastWish,
  mayMeanNo,
  saysNo,
  wantsSecond,
} from '../../src/second-opinion/words.ts';

/** What people write, and what it buys: `alone` and `named` ask another company, `beside` may be offered, `null` is nothing. */
const SENTENCES: readonly (readonly [string, Wish])[] = [
  // The whole message is the request.
  ['Get a second opinion', 'alone'],
  ['get a second opinion.', 'alone'],
  ['Second opinion please', 'alone'],
  ['A second opinion, please!', 'alone'],
  ['Get a second opinion 🙏', 'alone'],
  ['Can you get me a second opinion on this?', 'alone'],
  ['I’d like a second opinion', 'alone'],
  ['Please ask another model', 'alone'],
  ['Get a second opinion from another model', 'alone'],
  ['Get a second opinion on that from a different company', 'alone'],
  ['Ask another AI too', 'alone'],
  ['What would another model say?', 'alone'],
  ['What does another model think about this?', 'alone'],
  ['Ok, now give me a second opinion on your answer', 'alone'],
  ['Ask another model what it thinks', 'alone'],
  ['Now get another second opinion', 'alone'],
  ['Hol eine zweite Meinung', 'alone'],
  ['Eine zweite Meinung bitte', 'alone'],
  ['Kannst du mir eine zweite Meinung dazu holen?', 'alone'],
  ['Hol dazu bitte eine Zweitmeinung ein.', 'alone'],
  ['Ich hätte gern eine zweite Meinung', 'alone'],
  ['Frag mal ein anderes Modell', 'alone'],
  ['Bitte frag noch eine andere KI dazu', 'alone'],
  ['Was sagt ein anderes Modell dazu?', 'alone'],
  // With a subject, and no more than that.
  ['Get a second opinion about the contract', 'named'],
  ['Get a second opinion on the rent, please', 'named'],
  ['Get a second opinion on whether I should sell the car', 'named'],
  ['Could you get a second opinion on the cancellation fee?', 'named'],
  ['Hol eine zweite Meinung zum Vertrag', 'named'],
  ['Kannst du eine zweite Meinung zu der Miete holen?', 'named'],
  ['Hol bitte eine zweite Meinung, danke', 'alone'],
  // Beside something else it is offered at most.
  ['Is 900 a fair rent for this flat? Get a second opinion.', 'beside'],
  ['Is 900 a fair rent for this flat?\nAsk another model too.', 'beside'],
  ['What is the best tent for snow, and ask another model as well', 'beside'],
  ['Get a second opinion. Is this contract fair?', 'beside'],
  ['Get a second opinion on this and send it to Eva', 'beside'],
  ['Get a second opinion on this if it is worth it', 'beside'],
  ['Get a second opinion on this means what in German?', 'beside'],
  ['Ist die Miete fair? Hol eine zweite Meinung.', 'beside'],
  // A colon before or after it, a text to work on, or a question about the words.
  ['Please get a second opinion: is this contract fair?', null],
  ['Translate this email into German:\nGet a second opinion.', null],
  ['Translate into German: Get a second opinion', null],
  ['Übersetze ins Englische: Hol eine zweite Meinung', null],
  ['What does\nGet a second opinion\nmean?', null],
  ['What does “get a second opinion” mean?', null],
  ['Was heißt „Hol eine zweite Meinung“?', null],
  ['He wrote "Get a second opinion." What did he mean?', null],
  ['> Get a second opinion.\nWhat do I answer?', null],
  ['Should I get a second opinion?', null],
  ['Soll ich eine zweite Meinung holen?', null],
  ['What does a second opinion cost?', null],
  ['Write a mail to Eva and ask for a second opinion', null],
  ['My doctor told me to get a second opinion', null],
  ['Get a second opinion from a doctor', null],
  ['Find a second opinion on my knee from another doctor in Graz', null],
  ['Hol eine zweite Meinung von einem Arzt', null],
  ['Which model of the camera is another one that I could buy?', null],
  ['Compare the two models for me', null],
  ['', null],
  // Anything that denies it, wherever it stands.
  ['Do not under any circumstances\nask another model', null],
  ['Get a second opinion on this, no thanks', null],
  ['Get a second opinion? No, thanks.', null],
  ['Get a second opinion on the rent, no, never mind', null],
  ['Is this fair? Get a second opinion. Never mind.', null],
  ['Get a second opinion. I changed my mind.', null],
  ["Please don't\nget a second opinion", null],
  ['I never want to\nget a second opinion', null],
  ['Cancel that second opinion, it costs too much', null],
  ['A second opinion\nis not needed', null],
  ["Let's not\nask another model, please", null],
  ['Do not wait and ask another model', null],
  ['Eine zweite Meinung\nist nicht nötig', null],
  ['Hol bitte keine\nzweite Meinung', null],
  ['Hol eine zweite Meinung, ach nein, lass es', null],
  ['Frag auf keinen Fall ein anderes Modell', null],
];

test('second.words: only a message that is nothing but the request buys one', () => {
  assert.ok(SENTENCES.length >= 40);
  assert.deepEqual(
    SENTENCES.map(([text]) => [text, wantsSecond(text)]),
    SENTENCES.map(([text, wish]) => [text, wish]),
  );
});

const NO = [
  ...['No', 'No thanks', 'No, thanks.', 'No thank you', 'Nope', 'Nah', 'Not now', 'Better not', 'Leave it'],
  ...['No, leave it', 'Never mind.', 'never mind please', 'Never\nmind.', 'Stop', 'cancel', 'Undo', 'Don’t'],
  ...[
    'Forget it!',
    'I changed my mind',
    'No need, thanks',
    'Never mind 🙂',
    'Please cancel the second opinion 🙏🏽!',
  ],
  ...['Please, cancel\nthe second opinion.', 'Cancel the\r\nsecond opinion.', 'No second opinion …'],
  ...[
    'Nein',
    'Nein, danke',
    'Nein danke!',
    'Doch nicht',
    'Nein, doch nicht',
    'Lass es',
    'Nein, lass es bitte',
  ],
  ...['Lieber nicht', 'Schon gut', 'Vergiss es', 'Brauche ich nicht', 'Nicht nötig, danke', 'Stopp'],
];
const PERHAPS_NO = [
  ...[
    'Include the fees. Never mind the second opinion.',
    'Hmm, wait a moment',
    'I would rather not pay for it',
  ],
  ...[
    'That is too expensive',
    'Warte, ich schaue zuerst selbst',
    'Das ist mir zu teuer',
    'Later',
    '“Never mind.”',
  ],
  ...['Cancel the booking', 'Frag lieber Eva', 'It is not that important'],
];
const NO_NO = [
  'Yes',
  'And what about the fees?',
  'Include the fees',
  'Thanks!',
  'Ja bitte',
  'Und die Miete?',
  '🙏',
];

test('second.words_no: a plain no in both languages is one, and what may be one counts as doubt', () => {
  const all = [...NO, ...PERHAPS_NO, ...NO_NO];
  assert.deepEqual(
    all.map((text) => [text, saysNo(text), mayMeanNo(text)]),
    all.map((text) => [text, NO.includes(text), !NO_NO.includes(text)]),
  );
});

test('second.words_last: what the owner says after a request may end it, and a new request counts anew', () => {
  const wish = 'Get a second opinion';
  assert.deepEqual(lastWish([wish]), { wish: 'alone', at: 0 });
  assert.deepEqual(lastWish([wish, 'Include the fees']), { wish: 'alone', at: 0 });
  assert.deepEqual(lastWish([`Is it fair? ${wish}.`, wish]), { wish: 'alone', at: 1 });
  assert.deepEqual(lastWish([wish, 'No thanks', 'Hol eine zweite Meinung']), { wish: 'alone', at: 2 });
  for (const no of [...NO, ...PERHAPS_NO]) assert.equal(lastWish([wish, no, 'Include the fees']), null, no);
  assert.equal(lastWish(['Include the fees']), null);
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
const buysNothing = (text: string): boolean => saysNo(text) && wantsSecond(text) === null;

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
    assert.ok(buysNothing(text), text);
    assert.equal(wantsSecond('Is this fair? Get a second opinion. ' + text), null, text);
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
        wantsSecond('Is this fair? Get a second opinion. ' + text) === null &&
        lastWish(['Get a second opinion', text]) === null,
    ),
    [],
  );
});
