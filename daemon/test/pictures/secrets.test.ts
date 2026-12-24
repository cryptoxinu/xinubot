import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge } from '../../src/pictures/secrets.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { REAL } from './support/eyes.ts';

const judged = (text: string) => judge(text, new PatternRedactor());

test('secrets.real: a card, a password and a key are found in what the reader of the system really gave', () => {
  assert.equal(REAL.length, 6);
  for (const { name, read, hides, secrets } of REAL) {
    const got = judged(read.text);
    assert.deepEqual([...new Set(got.hides)], [hides], name);
    for (const part of secrets) assert.ok(!got.text.includes(part), `${name}: ${got.text}`);
  }
});

test('secrets.forms: the number of a card is found however its groups lie', () => {
  for (const text of [
    '4111 1111 1111 1111',
    '4111  1111  1111  1111  12/28\n123',
    '4111  1111\n1111  1111',
    'MEMBER SINCE 19\n4111\n1111\n1111\n1111\n01/30',
    '4111  1111  1111  1111\n4111\nVALID THRU 01/30',
    '3782  822463  10005',
    '41111111  11111111',
  ])
    assert.ok(judged(text).hides.includes('card_number'), text);
});

test('secrets.named: a value beside its name or under it is found without a colon', () => {
  for (const [text, secret] of [
    ['User  Password\nadmin  Kestrel7!\nguest  Harbour22', 'Harbour22'],
    ['Username\nPassword\nadmin\nKestrel7!', 'Kestrel7'],
    ['Password\nSummer!2024', 'Summer'],
    ['Password\nsunflower', 'sunflower'],
    ['WiFi password  sunflower', 'sunflower'],
    ['WiFi Key\na1b2 c3d4 e5f6 a7b8', 'c3d4'],
    ['Password:\nKestrel7! pine', 'pine'],
    ['Network password Kestrel77', 'Kestrel77'],
    ['Your PIN\n4821', '4821'],
    ['Your code is\n448  213', '213'],
  ] as const) {
    const got = judged(text);
    assert.ok(got.hides.length > 0, text);
    assert.ok(!got.text.includes(secret), got.text);
  }
});

test('secrets.plain: forms, tables, receipts and chats that only speak of such things stay as they are', () => {
  const numbers = Array.from({ length: 40 }, (_, i) => String(4000 + ((i * 7919) % 1000)));
  for (const text of [
    'Welcome back\nEmail\nPassword\nForgot password?\nSign in\nCreate account',
    'Username\nPassword\nRemember me\nLogin',
    'Password & Security\nChange Password\nTwo-Factor Authentication  On\nPassword  Last changed 3 May 2026',
    'Password  ••••••••\nWiFi Password  ********',
    'Password must be 8-20 characters\nPassword  Required\nNew password\nConfirm password',
    'Security key  Not set\nPassword  2026-05-03',
    'I forgot my password\nthanks',
    'Did you send the password\nYes I did yesterday\n09:41',
    'CORNER BAKERY\nSourdough loaf  6.50\nTOTAL  10.70\nVISA  **** 1111\nThank you',
    'BOARDING PASS\nGate  B22\nSeat  14C\nBooking ref  X7K9PQ\nFlight  BA 1482',
    'Year  2019  2020  2021  2022\nUnits  4111  4300  5120  6011\nCost  12  44  310  8',
    numbers.join('\n'),
    'Key features\nKey  Value\nSecret Santa  Friday\nToken ring network',
  ])
    assert.deepEqual(judged(text), { text, hides: [] });
});

test('secrets.again: what has been cleaned holds nothing to find, and a long text is judged at once', () => {
  for (const { read } of REAL) {
    const { text } = judged(read.text);
    assert.deepEqual(judged(text), { text, hides: [] });
  }
  const long = Array.from({ length: 8_000 }, (_, i) => `Row ${i}  ${1000 + i}  Password  x`).join('\n');
  const began = performance.now();
  judged(long.slice(0, 200_000));
  assert.ok(performance.now() - began < 20_000);
});
