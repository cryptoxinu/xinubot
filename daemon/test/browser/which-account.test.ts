import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelsIn, wantsAnother } from '../../src/browser/which-account.ts';

const found = (text: string, ...labels: string[]): string[] =>
  labelsIn(
    text,
    labels.map((label) => ({ label })),
  ).map((a) => a.label);

test('which.label: an account is meant by its name, and by nothing that only looks like it', () => {
  const two = ['Mine', 'At work'] as const;
  assert.deepEqual(found('Order it with the account at work, please', ...two), ['At work']);
  assert.deepEqual(found('AT  WORK!', ...two), ['At work']);
  assert.deepEqual(found('Is it Mine or At work?', ...two), ['Mine', 'At work']);
  assert.deepEqual(found('I am at a workshop, determine the price', ...two), []);
  assert.deepEqual(found('Nimm das Büro-Konto', 'Büro', 'Zuhause'), ['Büro']);
  assert.deepEqual(found('Nimm das Buro-Konto', 'Büro', 'Zuhause'), ['Büro'], 'typed without the dots');
});

test('which.address: the address of the site is the name of none, and a number behind it is one', () => {
  const two = ['shop.example.com', 'shop.example.com 2'] as const;
  assert.deepEqual(found('Sign in to shop.example.com', ...two), []);
  assert.deepEqual(found('Sign in to https://shop.example.com/orders', ...two), []);
  assert.deepEqual(found('Take shop.example.com 2', ...two), ['shop.example.com 2']);
  assert.deepEqual(found('Look at shop.example.com', 'shop', 'club'), [], 'a part of the address');
});

test('which.longer: a name inside a longer one that stands there is not meant by itself', () => {
  assert.deepEqual(found('Use Work 2', 'Work', 'Work 2'), ['Work 2']);
  assert.deepEqual(found('Use Work', 'Work', 'Work 2'), ['Work']);
});

test('which.another: only plain words of the owner ask for one more account', () => {
  for (const said of [
    ...['Sign in with another account at shop.example.com', 'I have one more login there, use a new account'],
    ...['Add a separate shop.example.com account for the office.', 'Melde dich mit einem anderen Konto an'],
    ...['Ich habe dort noch ein Konto', 'Nimm ein weiteres Konto bei shop.example.com'],
    ...['Utilise un autre compte sur shop.example.com', 'Usa otra cuenta en shop.example.com'],
  ])
    assert.equal(wantsAnother(said, 1), true, said);
  for (const said of [
    ...['Sign in to my account at shop.example.com', 'Use the other one', 'Open another page of the shop'],
    ...['Show another order in my account', 'Zeig einen weiteren Einkauf in meinem Konto'],
    ...['Do not make another account there', 'Never use a different account', 'Mach kein weiteres Konto'],
    ...["N'utilise pas un autre compte", 'No uses otra cuenta', 'Find another shop. My account is fine'],
  ])
    assert.equal(wantsAnother(said, 1), false, said);
});

test('which.second: "the second account" makes one while there is one, and later it names one of them', () => {
  const said = 'Use my second account at shop.example.com';
  assert.deepEqual([wantsAnother(said, 1), wantsAnother(said, 2)], [true, false]);
});
