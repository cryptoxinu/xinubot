import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leftIn, recognise, signInCodes } from '../../src/vault/recognise.ts';
import { suspect } from '../../src/vault/suspect.ts';
import { secretsAfter } from '../support/vault-read.ts';
import * as cases from './second-round.ts';

/** Whether each value is taken out whole. */
function holds(text: string, values: string, before?: string): void {
  const found = secretsAfter(text, before);
  let at = 0;
  for (const value of values.split(' + ')) {
    const start = text.indexOf(value, at);
    at = start + value.length;
    const isTaken = found.some((f) => f.start <= start && at <= f.end);
    assert.ok(isTaken, JSON.stringify([text, value, found.map((f) => text.slice(f.start, f.end))]));
  }
}

for (const name of ['sentences', 'told', 'services', 'described', 'rest', 'keySafe'] as const)
  test(`intake.${name === 'keySafe' ? 'key_safe' : name}: the values of this class are taken out whole`, () => {
    for (const [text, values, before] of cases[name]) holds(text, values, before);
  });

test('intake.lettered: a sign-in code with letters and a dash in front is taken out and not kept', () => {
  for (const text of cases.lettered) {
    const codes = signInCodes(text);
    assert.equal(codes.length, 1, text);
    assert.deepEqual(leftIn(text, codes), [], text);
    assert.deepEqual(recognise(text), [], 'no item is made of it');
  }
  for (const text of ['the promo code is SAVE-4471', 'order G-448213 is on its way', 'the G-448 bus is late'])
    assert.deepEqual(signInCodes(text), [], text);
});

test('intake.not_ours: bookings, building codes, engine faults, themed events and remarks are left alone', () => {
  const wrong = cases.none.flatMap(([text, before]) =>
    [...secretsAfter(text, before), ...signInCodes(text)].map(
      (f) => `${text} => ${text.slice(f.start, f.end)}`,
    ),
  );
  assert.deepEqual(wrong, []);
});

test('intake.half: a sign between two words, an address before its password and the name of a network', () => {
  const read = (text: string): string[] =>
    recognise(text).map((f) => `${f.kind}.${f.field}=${text.slice(f.start, f.end)}`);
  for (const [text, ...found] of [
    ['the hulu password is Fern & Kettle 9', 'login.password=Fern & Kettle 9'],
    ['the wifi password is Salt + Vinegar 12', 'wifi.password=Salt + Vinegar 12'],
    ['the netflix password is Rock and Roll 77', 'login.password=Rock and Roll 77'],
    ['my password is Tea & Toast', 'login.password=Tea & Toast'],
    ['the hulu password is marmaladejar and the gate is open', 'login.password=marmaladejar'],
    ['the hulu password is marmaladejar & the gate is open', 'login.password=marmaladejar'],
    [
      'use this email and password: pat@example.org / Zz31!kkpp',
      'login.user=pat@example.org',
      'login.password=Zz31!kkpp',
    ],
    ['wifi at the cafe: network Guest password maple9911', 'wifi.network=Guest', 'wifi.password=maple9911'],
    ['wifi in the cabin: ssid Seaview pw maple9911', 'wifi.network=Seaview', 'wifi.password=maple9911'],
  ])
    assert.deepEqual(read(text ?? ''), found, text);
});

test('intake.handed_on: who is sent a password or told one is not the password', () => {
  for (const text of [
    'send the wifi password to Kim',
    'text my netflix password to Robin',
    'please never share my password with anyone',
    'don’t share the password with strangers',
    'I gave the wifi password to Robin',
    'read the wifi password to grandma',
    'email the password to pat@example.org',
  ])
    assert.deepEqual(secretsAfter(text), [], text);
  for (const [text, value] of [
    ['set the wifi password to marzipan', 'marzipan'],
    ['I changed the password to pumpkin', 'pumpkin'],
    ['send Kim the wifi password, it is marmaladejar', 'marmaladejar'],
    ['send the wifi password marmaladejar to Kim', 'marmaladejar'],
  ] as const)
    holds(text, value);
});

/** What people write on any day, near misses left out. */
const EVERYDAY = [
  'cancel lunch',
  'what’s the weather like tomorrow?',
  'remind me to call the dentist on monday',
  'move the meeting with Robin to 3pm',
  'add milk, eggs and bread to the shopping list',
  'how long does it take to drive to Haifa?',
  'summarise this article for me',
  'draft a reply that says we can come at 7:30',
  'thanks, that was great',
  'book a table for four on friday evening',
  'what did we decide about the garden?',
  'translate this into Spanish please',
  'when is my next flight',
  'send Kim the photos from last weekend',
  'I need a birthday present for my sister',
  'what should I cook tonight with leftover rice',
  'turn this into three short paragraphs',
  'the train is late again',
  'ok sounds good',
  'can you find a plumber who works on sundays',
  'write a toast for the wedding',
  'was hältst du von dem Plan?',
  '¿a qué hora sale el tren?',
  'on se voit demain matin',
  'my back hurts after the run',
  'which of the two offers is cheaper',
  'put the notes from today into one page',
  'play something quiet',
  'the invoice was 1200 dollars, please file it',
  'the report has 340 pages',
];
test('intake.suspect: a word of the vault or a token that looks like a value goes to the second reader', () => {
  const seen = (list: readonly string[]): string[] => list.filter((text) => suspect(text));
  for (const text of [
    'our password for the lodge, you know, the bird one',
    'the password expired',
    'xk77-foo',
    '4471',
    'it is forty-four seventy-one',
    'use four four seven one',
  ])
    assert.ok(suspect(text), text);
  assert.ok(suspect('the bird one', { kind: 'wifi', field: 'password', gave: false }), 'after a question');
  assert.ok(!suspect('the bird one'));
  // Every sentence with a value is seen, also one that the rules already know.
  const values = [cases.told, cases.services, cases.keySafe].flat().map(([text]) => text);
  assert.deepEqual(
    values.filter((text) => !suspect(text)),
    [],
  );
  const asked = seen(EVERYDAY);
  assert.ok(asked.length / EVERYDAY.length <= 0.25, asked.join('\n'));
});
