import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { JUDGE_PARTS, judge } from '../../src/pictures/secrets.ts';
import { CODE_PARTS } from '../../src/redact/codes.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { PATTERNS, PATTERN_PARTS } from '../../src/redact/patterns.ts';
import { REAL } from './support/eyes.ts';

const judged = (text: string) => judge(text, new PatternRedactor());

test('secrets.real: a card, a password and a key are found in what the reader of the system really gave', () => {
  assert.equal(REAL.length, 11);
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
    // With something beside its rows, on either side of them, or on lines between them.
    '4111  EXP 12/28\n1111  CVV 123\n1111\n1111',
    '4111\n1111  VALID THRU\n1111  12/28\n1111  J DOE',
    '4111 1111  EXP 12/28\n1111 1111  CVV 123',
    '4111  1111  12/28\n1111  1111  123',
    'EXP 12/28  4111\nCVV 123  1111\n1111\n1111',
    'J DOE  4111  12/28\nACME  1111  123\nBANK  1111  x\nCARD  1111  y',
    '4111\nEXP 12/28\n1111\nCVV 123\n1111\n1111',
    '3782  EXP\n822463  12/28\n10005  J DOE',
    '• 4111  EXP\n• 1111  CVV\n• 1111\n• 1111',
    '4111  J DOE\n1111\n1111\n1111',
    '4111|1111|1111|1111',
    '4111/1111/1111/1111',
    '4111, 1111, 1111, 1111',
    '4111_1111_1111_1111',
    '4111 1111 1111 1111\n12/28\n123\n1/800/555/0100',
  ])
    assert.ok(judged(text).hides.includes('card_number'), text);
  assert.deepEqual(judged('4111  EXP 12/28\n1111  CVV 123\n1111\n1111').hides, ['card_number']);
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
    ['PIN  482193', '482193'],
    ['PIN\n482193', '482193'],
    ['PIN: 482193', '482193'],
    ['PIN\n4  8  2  1', '4  8'],
    ['PIN  4 8 2 1 9 3', '8 2'],
    ['PIN code  4821', '4821'],
    ['PIN code  48219301', '48219301'],
    ['Password\nSunflower', 'Sunflower'],
    ['PASSWORD\nSUNFLOWER', 'SUNFLOWER'],
    ['WiFi password\nSunflower', 'Sunflower'],
    ['Network\nPassword\nHarbour\nSunflower', 'Sunflower'],
    ['Password\nkestrel-marble-oven', 'marble'],
    ['WLAN-Schlüssel  83741920557163', '83741920557163'],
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
    'Email\nPassword\nSign in\nHarbour',
    'Passwort  vergessen?\nContraseña\nolvidaste',
    'Map pin 4821\nPassword AutoFill\nPassword  AutoFill',
    'Security key\nYubiKey 5C',
    'Office\nPIN code  110001',
    '2019  Harbour\n2020  Meridian\n2021  Kestrel\n2022  Ferry',
  ])
    assert.deepEqual(judged(text), { text, hides: [] });
});

test('secrets.tables: a table of numbers is hardly ever taken for a card', () => {
  let last = 7;
  const four = (): number => {
    last = (last * 48_271) % 2_147_483_647;
    return 1_000 + (last % 9_000);
  };
  const table = (rows: number): string =>
    Array.from({ length: rows }, () => `Row  ${four()}  ${four()}  ok`).join('\n');
  const held = (rows: number, below = ''): number =>
    Array.from({ length: 200 }, () => judged(table(rows) + below)).filter((j) => j.hides.length > 0).length;
  assert.equal(held(6), 0);
  assert.ok(held(4) <= 12);
  assert.equal(held(30, '\nVISA  **** 1111'), 0);
});

test('secrets.again: what has been cleaned holds nothing to find', () => {
  for (const { read } of REAL) {
    const { text } = judged(read.text);
    assert.deepEqual(judged(text), { text, hides: [] });
  }
});

test('secrets.quick: a long text is judged at once, also one that is names alone', () => {
  const lines = (n: number, line: (i: number) => string): string =>
    Array.from({ length: n }, (_, i) => line(i)).join('\n');
  for (const text of [
    lines(4_000, () => 'Password'),
    lines(4_000, () => 'User  Password'),
    lines(4_000, (i) => `Row ${i}  ${1000 + i}  Password  x`),
    lines(4_000, (i) => `${1000 + i}  ${2000 + i}  ${3000 + i}`),
  ]) {
    // The best of five, as a busy machine can hold up any one of them.
    let best = Infinity;
    for (let i = 0; i < 5 && best >= 1_000; i++) {
      const began = performance.now();
      judged(text);
      best = Math.min(best, performance.now() - began);
    }
    assert.ok(best < 1_000, `${best} ms: ${text.slice(0, 40)}`);
  }
});

test('secrets.version: a change of anything that the check calls or reads makes it another version', () => {
  const source = (path: string): string => readFileSync(join(import.meta.dirname, '../../src', path), 'utf8');
  const accepts = PATTERNS.map((p) => String(p.accept));
  for (const [path, parts, users] of [
    ['redact/patterns.ts', PATTERN_PARTS, accepts],
    ['redact/codes.ts', CODE_PARTS, accepts],
    ['pictures/secrets.ts', JUDGE_PARTS, [String(judge)]],
  ] as const) {
    const names = [...source(path).matchAll(/^(?:export )?(?:const|function) (\w+)/gm)].map(
      (m) => m[1] ?? '',
    );
    const code = [...users, ...Object.values(parts).map(String)].join('\n');
    const used = names.filter((n) => new RegExp(`(?<![\\w.'])${n}(?!\\w)`).test(code));
    assert.deepEqual(
      used.filter((n) => !(n in parts) && !['PATTERNS', 'judge', 'placeholder'].includes(n)),
      [],
      path,
    );
    assert.ok(used.length > 4, path);
  }
});
