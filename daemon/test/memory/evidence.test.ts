import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bears } from '../../src/memory/pass/evidence.ts';
import { bareIn, sumsIn } from '../../src/memory/pass/sums.ts';

test('evidence.bears: a value stands in the words with its sign, its currency and all of its digits', () => {
  const cases: [text: string, value: string, isSaid: boolean][] = [
    ['I am O- since birth', 'O-', true],
    ['I am O- since birth', 'O+', false],
    ['I am AB Rh-negative', 'AB−', true],
    ['It is A Positive', 'A+', true],
    ['It is A Positive', 'A', false],
    ['We went with plan A', 'plan A', true],
    ['The flat is a plus', 'a plus', true],
    ['The test was HIV-', 'HIV+', false],
    ['I watch Disney+ at night', 'Disney', true],
    ['The freezer is at −18 degrees', '18 degrees', false],
    ['The freezer is at minus 18 degrees', '-18 degrees', true],
    ['The freezer is at 18 degrees', '-18 degrees', false],
    ['ramipril -5 mg', '5 mg', true],
    ['It costs $5,000', '$5,000', true],
    ['It costs $5,000', '€5,000', false],
    ['It costs 5000', '€5000', false],
    ['It costs €5000', '5000', true],
    ['It costs 5 million', '5', false],
    ['It costs 5 million', '5 million', true],
    ['I take .5 mg', '5 mg', false],
    ['I take 1.5 mg', '1', false],
    ['Rent is 50 percent', '50%', true],
    ['The well-known Beta-Bank', 'Beta Bank', true],
    ['on 2030-05-09', '2030', true],
    ['The lawyers called', 'lawyer', false],
    ['我住在東京都', '東京', true],
  ];
  for (const [text, value, isSaid] of cases) assert.equal(bears(text, value), isSaid, `${text}: ${value}`);
  // What was pasted leaves spaces behind, and they cost no time.
  assert.equal(bears(`${' '.repeat(200_000)}5 mg`, '5 mg'), true);
});

test('evidence.sums: sums are read with their currency, and what is no sum is none', () => {
  assert.deepEqual(sumsIn('€1.500,00, $5k and 20 euros'), [
    { n: 1500, currency: 'euro' },
    { n: 5000, currency: 'dollar' },
    { n: 20, currency: 'euro' },
  ]);
  assert.deepEqual(sumsIn('EUR 1.500, chf 20, JPY3000 and 40 yen'), [
    { n: 1500, currency: 'euro' },
    { n: 20, currency: 'franc' },
    { n: 3000, currency: 'yen' },
    { n: 40, currency: 'yen' },
  ]);
  const bare = (text: string): number[] => bareIn(text).map((s) => s.n);
  assert.deepEqual(bare('paid back 200 of the €500'), [200]);
  assert.deepEqual(bare('paid Otto 2000'), [2000]);
  assert.deepEqual(bare('paid 200 of the EUR 500'), [200]);
  for (const text of [
    'on 3 May 2026',
    'in 2025',
    'at 5 pm',
    'at 17:30',
    'the 2nd time',
    '3 weeks ago',
    'am 3. Mai',
  ])
    assert.deepEqual(bare(text), [], text);
  assert.deepEqual(bare('two hundred'), [NaN]);
});
