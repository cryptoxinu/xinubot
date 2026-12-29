import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readIn } from '../../src/tasks/inputs/values.ts';
import type { TaskInput } from '../../src/tasks/schema/types.ts';

const input = (name: string, type: TaskInput['type']): TaskInput => ({ name, type, required: true });

for (const [words, money, doubtful, count, currency] of [
  ['Hotel budget: EUR 180 or USD 220.', null, true, null, null],
  ['Hotel budget: 180 EUR or 220 EUR.', null, true, null, null],
  ['Hotel budget: EUR 180 or 180.00 EUR.', '180 EUR', false, null, null],
  ['Hotel budget: 180 or 220.', null, true, null, null],
  ['Bill in EUR\n2 passengers', null, false, '2', 'EUR'],
  ['Bill in USD\r\n2 passengers, EUR 180.', '180 EUR', false, '2', 'USD'],
  ['For 2\nUSD please', null, false, '2', 'USD'],
  ['EUR 180.', '180 EUR', false, null, null],
  ['180 EUR.', '180 EUR', false, null, null],
  ['USD please, EUR 180.', '180 EUR', false, null, 'USD'],
] as const) {
  test(`one-question: separate amounts, counts and choices in ${JSON.stringify(words)}`, () => {
    const today = '2026-12-24' as Parameters<typeof readIn>[2];
    const billing = { ...input('billing currency', 'choice'), choices: ['EUR', 'USD'] };
    assert.deepEqual(readIn(input('hotel budget', 'money'), words, today), {
      value: money,
      isDoubtful: doubtful,
    });
    assert.deepEqual(readIn(input('passengers', 'number'), words, today), {
      value: count,
      isDoubtful: false,
    });
    assert.deepEqual(readIn(billing, words, today), { value: currency, isDoubtful: false });
  });
}

test('one-question: where two values could be meant none is taken, and the same one said twice is one', () => {
  const today = '2026-12-24' as Parameters<typeof readIn>[2];
  const [people, budget, rooms] = [
    input('passengers', 'number'),
    input('budget', 'money'),
    input('rooms', 'number'),
  ];
  for (const [of, words, value, isDoubtful] of [
    [budget, '900 euros or 1,200 euros', null, true],
    [budget, 'under 900, at most 700', null, true],
    [budget, '900 or 1200', null, true],
    [budget, 'under 900 euros, so 900 euros at most', '900 EUR', false],
    [budget, '900 euros, that is 900.00 euros', '900 EUR', false],
    [budget, 'EUR 180.', '180 EUR', false],
    [budget, 'USD  1,200.50', '1200.50 USD', false],
    [budget, 'CHF 180 or GBP 180', null, true],
    [budget, 'under 900 euros, the last one was 700 euros', '900 EUR', false],
    [budget, 'Lisbon in spring', null, false],
    [people, '2 passengers or 3 passengers', null, true],
    [people, '2 passengers, yes, 2 passengers', '2', false],
    [people, '2 or 3', null, true],
    [rooms, 'with 2 friends or 3 colleagues', null, false],
  ] as const)
    assert.deepEqual(readIn(of, words, today), { value, isDoubtful }, words);
});

test('one-question: of two fixed choices none is taken, and what is refused is no choice', () => {
  const today = '2026-12-24' as Parameters<typeof readIn>[2];
  const of = (...choices: string[]): Parameters<typeof readIn>[0] => ({
    ...{ name: 'choice', type: 'choice', choices },
  });
  const [company, cabin, way] = [
    of('Hertz', 'Sixt'),
    of('economy', 'premium economy', 'business'),
    of('car', 'train'),
  ];
  for (const [input, words, value, isDoubtful] of [
    [company, 'Hertz or Sixt', null, true],
    [company, 'sixt and hertz', null, true],
    [company, 'Hertz, no, Sixt', null, true],
    [company, 'at Sixt, please', 'Sixt', false],
    [company, 'Hertz, yes, Hertz', 'Hertz', false],
    [company, 'Hertz, not Sixt', 'Hertz', false],
    [company, 'Sixt instead of Hertz', 'Sixt', false],
    [company, 'not Hertz', null, true],
    [company, 'not for Hertz', null, true],
    [company, 'not for\nHertz', null, true],
    [company, 'not\r\nfor “Hertz”, Sixt please', 'Sixt', false],
    [company, 'not for “Hertz”', null, true],
    [company, 'not for “Hertz” or "Sixt"', null, true],
    [company, 'not for “Hertz”, or for Sixt', null, true],
    [company, 'neither Hertz, nor Sixt', null, true],
    [company, 'neither Hertz\nnor Sixt', null, true],
    [company, 'not for “Hertz”,\r\nor for Sixt', null, true],
    [company, 'not Hertz and\nSixt', null, true],
    [company, 'not Hertz\nSixt please', 'Sixt', false],
    [company, 'not Hertz.\nAnd Sixt please', 'Sixt', false],
    [company, 'not for “Hertz”\nSixt please', 'Sixt', false],
    [company, 'not for “Hertz”, Sixt please', 'Sixt', false],
    [company, '“Hertz” or “Sixt”', null, true],
    [company, 'not Hertz or Sixt', null, true],
    [company, 'in Lisbon on Friday', null, false],
    [cabin, 'premium economy', 'premium economy', false],
    [cabin, 'economy or premium economy', null, true],
    [way, 'a carefully chosen train', 'train', false],
    [way, 'by trains', 'train', false],
  ] as const)
    assert.deepEqual(readIn(input, words, today), { value, isDoubtful }, words);
});

for (const [words, money, count, doubtful] of [
  ['2 or 3 passengers', null, null, true],
  ['2, 3, or 4 passengers', null, null, true],
  ['2, 3 or 4 passengers, 180 EUR', '180 EUR', null, true],
  ['two, three, four or five passengers', null, null, true],
  ['neither 2 nor 3 passengers', null, null, true],
  ['Hotel budget: neither EUR 180 nor EUR 220.', null, null, false],
  ['Hotel budget: EUR 180, 200, or 220.', null, null, false],
  ['Hotel budget: not EUR 180, EUR 200 please.', '200 EUR', null, false],
  ['Hotel budget: not USD 1,800.50, EUR 1.200,50 per night.', '1200.50 EUR per night', null, false],
  ['two or three passengers', null, null, true],
  ['2 or 2 passengers', null, '2', false],
  ['2 passengers instead of 3 passengers', null, null, true],
  ['2 instead of 3 passengers', null, null, true],
  ['Hotel budget: 180 instead of 220 EUR.', null, null, false],
  ['Hotel budget: not EUR 180.', null, null, false],
  ['not EUR 180, EUR 200 please', '200 EUR', null, false],
  ['not 2 passengers, 3 passengers', null, '3', false],
  ['less than 180 EUR, 2 passengers', '180 EUR', '2', false],
] as const) {
  test(`tasks.groups: typed amounts in "${words}"`, () => {
    const today = '2026-12-24' as Parameters<typeof readIn>[2];
    assert.equal(readIn(input('hotel budget', 'money'), words, today).value, money);
    assert.deepEqual(readIn(input('passengers', 'number'), words, today), {
      value: count,
      isDoubtful: doubtful,
    });
  });
}

for (const [name, type, words, value, isDoubtful] of [
  ['passengers', 'number', 'Passengers:2 or 3', null, true],
  ['passengers', 'number', 'Passengers:2', '2', false],
  ['passengers', 'number', 'Passengers:12:30', null, false],
  ['hotel budget', 'money', 'Hotel budget:180 or 220 EUR', null, true],
  ['hotel budget', 'money', 'Hotel budget:180', '180', false],
  ['hotel budget', 'money', 'Hotel budget:12:30', null, false],
] as const) {
  test(`tasks.ownership: typed value in "${words}"`, () => {
    const today = '2026-12-24' as Parameters<typeof readIn>[2];
    assert.deepEqual(readIn(input(name, type), words, today), { value, isDoubtful });
  });
}

for (const [name, type, words] of [
  ['passengers', 'number', 'Passengers: 2 or maybe 3'],
  ['passengers', 'number', 'Passengers:two, or possibly three'],
  ['hotel budget', 'money', 'Hotel budget: 180 EUR or maybe 220 EUR'],
  ['hotel budget', 'money', 'Hotel budget:180 or perhaps 220 EUR'],
  ['hotel budget', 'money', 'Hotel budget: 180 EUR, 200 or maybe 220'],
] as const) {
  test(`tasks.uncertain: alternatives before preference in "${words}"`, () => {
    const today = '2026-12-24' as Parameters<typeof readIn>[2];
    assert.deepEqual(readIn(input(name, type), words, today), { value: null, isDoubtful: true });
  });
}
