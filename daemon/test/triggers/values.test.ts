import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  atPointer,
  fieldsOf,
  itemOf,
  nameIn,
  numberIn,
  passes,
} from '../../src/scheduler/triggers/values.ts';

test('event_source.values: the first number of a text, as people write it', () => {
  for (const [text, n] of [
    ...[['1299', 1299] as const, ['€ 1.299,00', 1299] as const, ['$1,299.00 each', 1299] as const],
    ...[['1 299 kr', 1299] as const, ['CHF 1’299.50', 1299.5] as const, ['1,234,567', 1_234_567] as const],
    ...[['0.125', 0.125] as const, ['12,5 %', 12.5] as const, ['-4 °C', -4] as const],
    ...[['iPhone-5', 5] as const, ['about 12345.678', 12_345.678] as const, ['sold out', null] as const],
    ...[['3 left of 20', 3] as const, ['', null] as const, ['−7', -7] as const],
  ])
    assert.equal(numberIn(text), n, text);
  // A long row of digits and signs takes no time.
  const began = performance.now();
  numberIn(`${'1,'.repeat(100_000)}x`);
  numberIn(`-${' '.repeat(100_000)}x`);
  assert.ok(performance.now() - began < 1000);
});

test('event_source.values: a place in JSON, what an entry is known by, and what a filter asks', () => {
  const v = { offers: [{ price: { amount: 99.5 } }, { 'a/b': 'x' }], none: null };
  assert.deepEqual(
    [
      '/offers/0/price/amount',
      '/offers/1/a~1b',
      '',
      '/none',
      '/offers/2',
      '/offers/00',
      '/toString',
      'x',
    ].map((p) => atPointer(v, p)),
    [99.5, 'x', v, null, undefined, undefined, undefined, undefined],
  );
  assert.equal(nameIn(itemOf({ id: 7, views: 1 })), nameIn(itemOf({ id: 7, views: 2 })));
  assert.notEqual(nameIn(itemOf({ views: 1 })), nameIn(itemOf({ views: 2 })));

  const offer = fieldsOf(itemOf({ title: 'Red Lamp', price: { amount: '1.299,00 €' }, stock: 3 }), {
    url: 'u',
  });
  for (const [field, op, value, holds] of [
    ['title', 'contains', 'lamp', true],
    ['title', 'equals', ' red lamp', true],
    ['price.amount', 'below', 1300, true],
    ['price.amount', 'above', '1299.5', false],
    ['stock', 'equals', 3, true],
    ['stock', 'above', 3, false],
    ['title', 'above', 1, false],
    ['nothing', 'equals', '', false],
    ['url', 'equals', 'u', true],
    ['value', 'contains', 'Red Lamp', true],
  ] as const)
    assert.equal(passes([{ field, op, value }], offer), holds, `${field} ${op} ${value}`);
  assert.equal(passes([], offer), true);
});
