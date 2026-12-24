import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK_CASES } from '../../../evals/vault-intake/corpus-check.ts';
import { CASES, fake } from '../../../evals/vault-intake/corpus.ts';
import { score } from '../../../evals/vault-intake/score.ts';
import { gather } from '../../src/vault/gather.ts';
import { leftIn, recognise, signInCodes, suspect } from '../../src/vault/recognise.ts';
import { GIVES, GIVES_NOTHING } from './sentences.ts';

const j = (...parts: string[]): string => parts.join('');
/** The finds of a text, as `kind.field=value`. */
const read = (text: string): string[] =>
  recognise(text).map((f) => `${f.kind}.${f.field}=${text.slice(f.start, f.end)}`);
/** What is taken out of a text and hidden, without the names beside it. */
const secretsOf = (text: string): string =>
  recognise(text)
    .filter((f) => f.field !== 'user' && f.field !== 'network')
    .map((f) => text.slice(f.start, f.end))
    .join(' ');
const kinds = (text: string): string[] => recognise(text).map((f) => `${f.kind}.${f.field}`);

test('intake.sets: no worse than the study on each set, and no door code is taken for a code of a sign-in', () => {
  const sets = {
    dev: { cases: CASES.filter((c) => c.set === 'dev'), missed: 0, wrong: 0 },
    held: { cases: CASES.filter((c) => c.set === 'held'), missed: 1, wrong: 0 },
    check: { cases: CHECK_CASES, missed: 2, wrong: 0 },
  };
  for (const [name, { cases, missed, wrong }] of Object.entries(sets)) {
    const s = score(cases);
    assert.ok(s.missed <= missed, `${name}: missed ${s.missedCases.join()}`);
    assert.ok(s.falseCatches <= wrong, `${name}: wrong ${s.falseCases.join()}`);
    assert.equal(s.dropped, 0, name);
    assert.deepEqual(
      cases.filter((c) => signInCodes(c.text).length > 0),
      [],
    );
  }
});

test('intake.sets: values that belong together are named as the fields of one thing', () => {
  const secret = j('Kettle', '!Nine', '42');
  assert.deepEqual(read(`netflix is sam / ${secret}`), ['login.user=sam', `login.password=${secret}`]);
  assert.deepEqual(read(`shop: sam.r@example.com, password ${secret}`), [
    'login.user=sam.r@example.com',
    `login.password=${secret}`,
  ]);
  assert.deepEqual(read('my card is 4111 1111 1111 1111 exp 03/29 cvv 123'), [
    'card.number=4111 1111 1111 1111',
    'card.expiry=03/29',
    'card.code=123',
  ]);
  assert.deepEqual(kinds('amex 3782 822463 10005 4 digit code 1234'), ['card.number', 'card.code']);
  assert.deepEqual(kinds(`wifi: BlueHeron / ${j('trout', '-lake', '-77')}`), [
    'wifi.network',
    'wifi.password',
  ]);
  assert.deepEqual(read(`WIFI:T:WPA;S:trout;P:trout;;`), ['wifi.network=trout', 'wifi.password=trout']);
  assert.deepEqual(kinds('the pin for my debit card is 4821'), ['card.pin']);
  assert.deepEqual(kinds('account 000123456789, routing 110000000, sort code 20-00-00'), [
    'bank.number',
    'bank.routing',
    'bank.routing',
  ]);
  assert.deepEqual(read(`API_TOKEN=${j('Abc!', 'def123')}`), [`key.key=${j('Abc!', 'def123')}`]);
});

test('intake.sets: numbers and codes of a company or a programme (R-377)', () => {
  assert.deepEqual(read('our company code for Hertz is HZ-48213'), ['membership.number=HZ-48213']);
  assert.deepEqual(read('corporate code 4821'), ['membership.number=4821']);
  assert.deepEqual(read('frequent flyer number 88213344'), ['membership.number=88213344']);
  assert.deepEqual(read('my gym membership no. 20031'), ['membership.number=20031']);
  assert.deepEqual(read('member number is four four seven one two'), [
    'membership.number=four four seven one two',
  ]);
  assert.deepEqual(read('discount code: STAFF20'), ['membership.number=STAFF20']);
  for (const clean of [
    'she has been a member since 2019',
    'the club has 240 members and 12 trainers',
    'use promo code SAVE20 at the till',
    'what is a corporate code for?',
    'the company code of conduct is on page 12',
    'the loyalty programme ends in 2027',
    'I forgot my member number',
  ])
    assert.deepEqual(read(clean), [], clean);
});

test('intake.sets: an account number ends where the words after it begin', () => {
  const [be, es, de] = ['BE68 5390 0754 7034', 'ES91 2100 0418 4502 0005 1332', 'DE89370400440532013000'];
  const accounts = (text: string): string[] =>
    recognise(text)
      .filter((f) => f.kind === 'bank')
      .map((f) => text.slice(f.start, f.end));
  for (const n of [be, be.replaceAll(' ', ''), es, de])
    for (const after of [' please', ' by Friday', ' from me', ', thanks', ''])
      assert.deepEqual(accounts(`transfer to ${n}${after}`), [n], after);
  assert.deepEqual(accounts(`${be} ${es} ${de}`), [be, es, de]);
  assert.deepEqual(accounts('in 2024 room AB12 some more words here and there'), []);
});

test('intake.everyday: the code of a lock and a plain password are found however the sentence is built', () => {
  const missed = GIVES.filter(([text, value]) => secretsOf(text) !== value);
  assert.deepEqual(
    missed.map(([text]) => `${text} => ${secretsOf(text)}`),
    [],
  );
  assert.deepEqual(
    GIVES.filter(([text]) => signInCodes(text).length > 0),
    [],
  );
});

test('intake.everyday: a time, a price, a place and a word about a password are left alone', () => {
  const wrong = GIVES_NOTHING.filter((text) => secretsOf(text) !== '');
  assert.deepEqual(
    wrong.map((text) => `${text} => ${secretsOf(text)}`),
    [],
  );
});

test('intake.everyday: the codes are named after their lock', () => {
  const titles = (text: string): string[] => gather([text], [recognise(text)]).map((g) => g.title);
  assert.deepEqual(titles('The keypad at the workshop is 7788.'), ['Workshop']);
  assert.deepEqual(titles('4471 opens the gate'), ['Gate']);
  assert.deepEqual(titles("The alarm's 9034"), ['Alarm']);
  assert.deepEqual(titles('Das Tor geht mit 4471 auf'), ['Tor']);
  // Which of the two is the new one the words say and code does not: both keep the name of the lock.
  assert.deepEqual(titles('The gate code changed from 4471 to 5582'), ['Gate code', 'Gate code']);
});

test('a code of a sign-in is one only by the words of a code that is good once, and never beside a lock', () => {
  const codes = (text: string): string[] => signInCodes(text).map((c) => text.slice(c.start, c.end));
  assert.deepEqual(codes('482913 is your Example verification code'), ['482913']);
  assert.deepEqual(codes('the one-time login code is 482913'), ['482913']);
  assert.deepEqual(recognise('the one-time login code is 482913'), []);
  for (const kept of [
    'the door code is 4471',
    'my backup code for the login is 55192043',
    'access code 9921',
    'the login code is 482913',
    'the landlord texted me that the gate code is 4471',
  ])
    assert.deepEqual([codes(kept), recognise(kept).length], [[], 1], kept);
});

test('in a block of code only what proves itself is taken, and a stand-in is no word of the owner', () => {
  const key = fake('sk_test_', 30, 3);
  const code = `look:\n\`\`\`ts\nconst door = "4471"; // the password is ${j('hunter', 'Two', '22')}x\n`;
  const text = `${code}const k = '${key}';\n\`\`\`\nthe gate code is 2580`;
  const taken = read(text);
  assert.ok(taken.includes(`key.key=${key}`) && taken.includes('code.code=2580'));
  assert.ok(!taken.some((f) => f.endsWith('=4471')));
  assert.deepEqual(
    recognise('my card is [vault: Visa ending 1111] and the password is [removed: password]'),
    [],
  );
  assert.deepEqual(recognise('the password is [vault: Netflix] sam'), []);
});

test('what is left once the finds are out holds nothing that the redactor finds, and a second look says the same', () => {
  for (const c of [...CASES, ...CHECK_CASES]) {
    const taken = [...recognise(c.text), ...signInCodes(c.text)];
    assert.deepEqual(leftIn(c.text, taken), [], c.id);
    assert.deepEqual(recognise(c.text), recognise(c.text), c.id);
  }
});

test('a long paste is read in a moment', () => {
  for (const part of [
    'a-',
    'a/',
    'one ',
    'password ',
    '4111 ',
    'member ',
    'gate ',
    'the gate is 4471 or ',
    '=',
    'WIFI:',
    'x@y.',
    '```\n',
  ]) {
    const from = process.hrtime.bigint();
    recognise(part.repeat(Math.ceil(60_000 / part.length)));
    const ms = Number((process.hrtime.bigint() - from) / 1_000_000n);
    assert.ok(ms < 10_000, `${JSON.stringify(part)}: ${ms} ms`);
  }
});

test('a message with a word of step 2 beside something that is no word is one for the reader', () => {
  assert.equal(suspect('the key thing is xk77-foo'), true);
  assert.equal(suspect('Book the garage for the car service next week.'), false);
});
