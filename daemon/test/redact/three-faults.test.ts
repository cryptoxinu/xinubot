import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';

const redactor = new PatternRedactor();
const clean = (text: string): string => redactor.redact(text).text;
/** Numbers that the schemes keep for tests, in parts, so that no file holds one whole. */
const AMEX = ['3782', '822463', '10005'];
const VISA = ['4111', '1111', '1111', '1111'];

test('redact.three_faults: the name of a function is no value', () => {
  for (const text of [
    'password = input("Your password: ")',
    'password = getpass()',
    'const password = readLine(stdin);',
    'password: prompt("say it")',
    'password = hash(user)',
    'pwd = os.getenv("X")',
  ])
    assert.equal(clean(text), text);
  assert.equal(clean('password = lift(Heavy9!'), 'password = [removed: password]');
  assert.equal(clean('password: Tr0ub(dor)3'), 'password: [removed: password])3');
});

test('redact.three_faults: a word about a value is not the value', () => {
  for (const text of [
    'password: required',
    'Password: optional',
    'password = undefined',
    'the password: wrong again',
    'password: Required.',
  ])
    assert.equal(clean(text), text);
  assert.equal(clean('password: requiredX9'), 'password: [removed: password]');
});

test('redact.three_faults: a card ends where its grouping ends, whatever number follows', () => {
  for (const sign of [' ', '-']) {
    for (const number of [AMEX, VISA]) {
      const card = number.join(sign);
      for (const after of ['', ' 1234', ' 123', ' 12/29', ' 12/29 1234', ', 1234'])
        assert.equal(clean(`card ${card}${after}`), `card [removed: card_number]${after}`, sign + after);
    }
  }
  assert.equal(clean(`card ${VISA.join('')} 123`), 'card [removed: card_number] 123');
  // A number that only holds one is none.
  for (const text of [`ref ${VISA.join('')}123456`, `ref 9${AMEX.join('')}`]) assert.equal(clean(text), text);
});

test('redact.stand_in: a stand-in parts a text like a placeholder, and hides nothing', () => {
  for (const text of [
    'password: [vault: shop.example login, sam]',
    'token=[vault: API key ending x9Zq]',
    'the card [vault: Visa ending 1111] 12/29',
  ])
    assert.equal(clean(text), text);
  const card = VISA.join(' ');
  assert.equal(clean(`[vault: ${card}]`), '[vault: [removed: card_number]]');
  assert.equal(clean(`[vault: password: hunter-2-x]`), '[vault: password: [removed: password]]');
  assert.equal(clean('password: [vault: a\nb]'), 'password: [removed: password] a\nb]');
  const { value } = redactor.redactJson({ password: '[vault: shop.example login]', pin: 1 });
  assert.deepEqual(value, { password: '[vault: shop.example login]', pin: 1 });
});

test('redact.kept: what the owner put back is left alone, whole, until that is taken back', () => {
  const r = new PatternRedactor();
  const card = VISA.join(' ');
  const release = r.keep(`sam / ${card}`);
  assert.equal(r.redact(`call it ${card}, please`).text, `call it ${card}, please`);
  assert.equal(r.redact(`card ${AMEX.join(' ')}`).text, 'card [removed: card_number]');
  assert.deepEqual(r.redactJson({ note: card }).value, { note: card });
  const second = r.keep(`sam / ${card}`);
  release();
  release();
  assert.equal(r.redact(card).text, card);
  second();
  assert.equal(r.redact(card).text, '[removed: card_number]');
  r.keep('password: hunter-2-xyz');
  assert.equal(r.redact('password: hunter-2-x').text, 'password: [removed: password]');
});
