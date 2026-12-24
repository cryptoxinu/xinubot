import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK_CASES } from '../../../evals/vault-intake/corpus-check.ts';
import { CASES, fake } from '../../../evals/vault-intake/corpus.ts';
import { score } from '../../../evals/vault-intake/score.ts';
import { gather } from '../../src/vault/gather.ts';
import { type Found, isSecretField } from '../../src/vault/kinds.ts';
import { contextOf, leftIn, recognise, signInCodes } from '../../src/vault/recognise.ts';
import { suspect } from '../../src/vault/suspect.ts';
import { BY_CLASS, KNOWN_GAPS, NOTHING_BY_CLASS } from './classes.ts';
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

/** The finds of a message that is read with the one before it. */
function readAfter(text: string, before: string | undefined): Found[] {
  if (before === undefined) return recognise(text);
  const gave = recognise(before).filter((f) => isSecretField(f.kind, f.field));
  return recognise(text, contextOf(before, gave));
}
const secretsAfter = (text: string, before?: string): Found[] =>
  readAfter(text, before).filter((f) => isSecretField(f.kind, f.field));

test('intake.classes: values of words, signs, dials, programmes, papers, and the second of two messages', () => {
  for (const [text, values, before] of BY_CLASS) {
    const found = secretsAfter(text, before);
    let at = 0;
    for (const value of values.split(' + ')) {
      const start = text.indexOf(value, at);
      at = start + value.length;
      const isTaken = found.some((f) => f.start <= start && at <= f.end);
      assert.ok(isTaken, JSON.stringify([text, value, found.map((f) => text.slice(f.start, f.end))]));
    }
  }
});

test('intake.classes: what only sounds like one of them is left alone', () => {
  const wrong = NOTHING_BY_CLASS.flatMap(([text, before]) =>
    secretsAfter(text, before).map((f) => `${text} => ${text.slice(f.start, f.end)}`),
  );
  assert.deepEqual(wrong, []);
});

test('intake.suspect: a second reader sees what the rules miss, and at most 20 in 100 messages without a secret', () => {
  for (const [text] of KNOWN_GAPS) assert.ok(suspect(text), text);
  for (const text of [
    'our password for the lodge, you know, the bird one',
    'mein Passwort steht da: das mit dem Fuchs',
  ])
    assert.ok(suspect(text), text);
  const clean = NOTHING_BY_CLASS.map(([text]) => text);
  const asked = clean.filter(suspect).length;
  assert.ok(asked / clean.length <= 0.2, `${asked} of ${clean.length}`);
});

test('intake.half: a value of several words is never cut in half', () => {
  for (const value of [
    'salt and pepper',
    'winter never sleeps',
    'time for tea',
    'cat in the hat',
    'sun at noon',
  ])
    for (const lead of ['the password is ', 'my wifi password: ', 'das Passwort ist '])
      assert.equal(secretsOf(lead + value), value, lead + value);
  // A new sentence without a mark between the two is none of it.
  assert.equal(secretsOf('the password is pelican and the pin is 4471'), 'pelican 4471');
  assert.equal(secretsOf('the password is pelican for the school portal'), 'pelican');
});

test('intake.phone: the number of a firm is no code of the lock it looks after', () => {
  for (const text of [
    'the alarm company is Example Security, their number is 0800 5550199',
    'ring the alarm people on 5550142',
    'alarm: call 555-0142 if it goes off',
    "the security firm's number is 020 7946 0958",
    'Der Alarmdienst: ruf 030 5550199 an',
    'La alarma: llama al 900 555 019',
  ])
    assert.equal(secretsOf(text), '', text);
  assert.equal(secretsOf('call them, the alarm code is 5550142'), '5550142');
  assert.equal(secretsOf('ring me when you are at the gate, code 4471'), '4471');
});

test('intake.pins: a pin of a board is none of a card', () => {
  for (const text of [
    'Connect pin 4821 of the board',
    'solder pin 1204 to ground',
    'Verbinde Pin 1204 mit Masse',
    'Our pin badge order is 5000 pieces',
    'the lapel pin run is 2500',
    'the pin board costs 1200',
    'bowling pin number 4821',
  ])
    assert.equal(secretsOf(text), '', text);
  assert.equal(secretsOf('the pin for the board room is 4821'), '4821');
  assert.equal(secretsOf('door pin 4821'), '4821');
  assert.equal(secretsOf('the pin set on the alarm is 4821'), '4821');
});

test('intake.way_in: who gets in with a number uses a code, though no lock is named', () => {
  for (const [text, value] of [
    ['The cleaner gets in with 7788', '7788'],
    ['my sister lets herself in with 9034, always has', '9034'],
    ['the nanny comes in with 5582 on Mondays', '5582'],
    ['Die Putzhilfe kommt mit 7788 rein', '7788'],
    ['La limpiadora entra con 7788', '7788'],
    ['la voisine entre avec le 6613', '6613'],
  ] as const)
    assert.equal(secretsOf(text), value, text);
  for (const text of [
    'the party got in with 2413 votes',
    'she gets in with 1450 points to spare',
    'the bid comes in with 1200',
    'er kommt mit 2024 Leuten',
    'the train gets in at 1745',
    'The code of conduct is from 2024',
    'the code of practice changed in 2019',
  ])
    assert.equal(secretsOf(text), '', text);
});

test('intake.topics: what people say about passwords holds none, and a name in the same place still leads to one', () => {
  for (const text of [
    'password management is tedious',
    'password leaks are everywhere',
    'password reset emails keep landing in spam',
    'I changed the password in settings',
    'the password is important',
    'Passwort Änderung ist Pflicht',
    'la contraseña es importante',
    'compartir la contraseña está prohibido',
    'partager son mot de passe est dangereux',
    'condividere la password è vietato',
    'partilhar a senha é proibido',
    'wachtwoord delen is verboden',
  ])
    assert.equal(secretsOf(text), '', text);
  for (const [text, value] of [
    ['password netflix is juniper', 'juniper'],
    ['password university is juniper', 'juniper'],
    ['the password reset to juniper', 'juniper'],
    ['password changed to juniper yesterday', 'juniper'],
    ['password management is Quokka99!', 'Quokka99!'],
    ['ho cambiato la password in ginepro', 'ginepro'],
  ] as const)
    assert.equal(secretsOf(text), value, text);
});

test('intake.members: the number of a member is found where the word for a number comes first', () => {
  for (const [text, value] of [
    ['mi número de socio del club es 48213', '48213'],
    ["numéro d'adhérent 482135", '482135'],
    ['numéro de client: 482135', '482135'],
    ['il mio numero cliente è 482135', '482135'],
    ['o meu número de sócio é 48213', '48213'],
  ] as const) {
    const found = recognise(text);
    assert.deepEqual(
      found.map((f) => [f.kind, text.slice(f.start, f.end)]),
      [['membership', value]],
      text,
    );
  }
  for (const text of [
    'el cliente pidió 482135 unidades',
    'el número de socios subió a 48213',
    'le client a payé 482135',
  ])
    assert.deepEqual(recognise(text), [], text);
});

test('intake.keypad: signs pressed around a number are a way in, and no menu of a telephone', () => {
  for (const [text, value] of [
    ['to get in press star 4471 pound', 'star 4471 pound'],
    ['you come in by pressing star 4471 hash', 'star 4471 hash'],
    ['um reinzukommen drück Stern 4471 Raute', 'Stern 4471 Raute'],
    ['para entrar marca asterisco 4471 almohadilla', 'asterisco 4471 almohadilla'],
    ['pour entrer tape étoile 4471 dièse', 'étoile 4471 dièse'],
  ] as const)
    assert.equal(secretsOf(text), value, text);
  for (const text of [
    'press 1 for sales',
    'dial star 67 before the number',
    'press star 6 to unmute',
    'to get in touch dial 4471 then pound',
    'to get into the meeting dial 48213 pound',
  ])
    assert.equal(secretsOf(text), '', text);
});

test('intake.speed: a million characters of the worst kind are read and put together in under a second', () => {
  const strong = j('Plum', 'Tree!42 ');
  // One spare run takes the first look at the code out of the figure.
  for (const part of [strong, strong, '4111 1111 1111 1111 ', '[vault: Netflix] ', 'the gate is 4471 or ']) {
    const text = part.repeat(Math.ceil(1_000_000 / part.length));
    const from = process.cpuUsage();
    const groups = gather([text], [recognise(text)]);
    const { user } = process.cpuUsage(from);
    if (part.startsWith('[')) assert.deepEqual(groups, []);
    assert.ok(user < 1_000_000, `${JSON.stringify(part)}: ${user / 1000} ms`);
  }
});

test('intake.speed: no other text takes more time than its length asks for', () => {
  for (const part of [
    'a-',
    'a/',
    'one ',
    'password ',
    '4111 ',
    'member ',
    'gate ',
    '=',
    'WIFI:',
    'x@y.',
    '```\n',
    'L 14 ',
  ]) {
    const text = part.repeat(Math.ceil(100_000 / part.length));
    const from = process.cpuUsage();
    gather([text], [recognise(text)]);
    suspect(text);
    const { user } = process.cpuUsage(from);
    assert.ok(user < 3_000_000, `${JSON.stringify(part)}: ${user / 1000} ms`);
  }
});

test('intake.limit: above 200 finds the rest is taken as it stands, and nothing of it is let through', () => {
  const values = Array.from({ length: 400 }, (_, i) => j('Plum', `Tree!${1000 + i}`));
  const text = `list ${values.join(' ')} end`;
  const groups = gather([text, 'the gate is 4471'], [recognise(text), recognise('the gate is 4471')]);
  const left = (block: number, whole: string): string =>
    groups
      .flatMap((g) => g.places)
      .filter((p) => p.block === block)
      .toSorted((a, b) => b.start - a.start)
      .reduce((s, p) => s.slice(0, p.start) + s.slice(p.end), whole);
  assert.equal(left(0, text).trim(), 'list');
  assert.equal(left(1, 'the gate is 4471'), 'the gate is ');
  assert.ok(groups.length <= 205, String(groups.length));
  assert.equal(groups.at(-1)?.kind, 'note');
});

test('a message with a word of step 2 beside something that is no word is one for the reader', () => {
  assert.equal(suspect('the key thing is xk77-foo'), true);
  assert.equal(suspect('Book the garage for the car service next week.'), false);
});
