import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type DayRates, readRates } from '../../src/lookups/rates.ts';
import { NeedsRates, oneSumOf } from '../../src/trackers/one-sum.ts';
import { ratesAnswer } from '../support/lookup-answers.ts';

const DAY = '2027-01-14';
const rates: DayRates = readRates(ratesAnswer(DAY));
const sums = (all: Record<string, bigint>, field = 'amount') => [
  { field, all: new Map(Object.entries(all)) },
];
const first = (out: JsonObject): JsonObject =>
  (out['oneSum'] as JsonObject[] | undefined)?.[0] ?? assert.fail(JSON.stringify(out));

test('sums.one: each currency is converted as a whole, the parts add up, and day and source stand beside it', () => {
  const out = oneSumOf(sums({ EUR: 10_000n, USD: -10_801n, JPY: 5_000n }), { to: 'EUR', found: { rates } });
  assert.deepEqual(first(out), {
    ...{ field: 'amount', sum: '30.85 EUR' },
    parts: [
      { of: '100.00 EUR' },
      // 108.01 / 1.08 is 100.00925…
      { of: '-108.01 USD', is: '-100.01 EUR', rate: '1 USD = 0.925926 EUR' },
      // 5000 / 162 is 30.8641…
      { of: '5000 JPY', is: '30.86 EUR', rate: '1 JPY = 0.00617284 EUR' },
    ],
  });
  assert.deepEqual((out['rates'] as JsonObject)['day'], DAY);
  assert.ok(typeof out['oneSumNote'] === 'string');
  assert.match(out['oneSumNote'], /the European Central Bank of 2027-01-14/);
  // Between two that are not the euro, and into one without a smaller coin.
  assert.equal(first(oneSumOf(sums({ GBP: 80n }), { to: 'USD', found: { rates } }))['sum'], '1.08 USD');
  assert.equal(first(oneSumOf(sums({ USD: 108n }), { to: 'JPY', found: { rates } }))['sum'], '162 JPY');
  // Half of the smallest coin goes away from zero, on both sides of it.
  const half: DayRates = { day: DAY, perEuro: { EUR: '1', USD: '2' } };
  for (const [minor, sum] of [
    [1n, '0.01 EUR'],
    [-1n, '-0.01 EUR'],
    [3n, '0.02 EUR'],
  ] as const)
    assert.equal(first(oneSumOf(sums({ USD: minor }), { to: 'EUR', found: { rates: half } }))['sum'], sum);
});

test('sums.one: what has no rate is in no sum and is named, and without rates there is none, in one line', () => {
  const some = first(oneSumOf(sums({ EUR: 100n, KES: 900n }), { to: 'EUR', found: { rates } }));
  assert.deepEqual([some['sum'], some['notInIt']], ['1.00 EUR', ['9.00 KES']]);
  for (const [to, found, why] of [
    ['KES', { rates }, /gives no rate for KES/],
    ['EUR', { why: 'It is switched off.' }, /switched off/],
  ] as const) {
    const out = oneSumOf(sums({ EUR: 100n, USD: 900n }), { to, found });
    assert.ok(typeof out['noOneSum'] === 'string');
    assert.match(out['noOneSum'], why);
    assert.equal(out['oneSum'], undefined);
  }
});

test('sums.one: nobody is asked for a rate where all is in that currency already', () => {
  assert.deepEqual(oneSumOf(sums({ EUR: 250n }), { to: 'EUR' }), {
    oneSum: [{ field: 'amount', sum: '2.50 EUR' }],
  });
  assert.throws(() => oneSumOf(sums({ EUR: 250n, USD: 1n }), { to: 'EUR' }), NeedsRates);
});
