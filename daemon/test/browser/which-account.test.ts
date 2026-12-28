import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelsIn } from '../../src/browser/which-account.ts';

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
