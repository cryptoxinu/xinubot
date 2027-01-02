import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { HOW } from '../../src/capture/hint.ts';
import { type Reading, readBy } from '../../src/capture/patterns.ts';
import { proved } from '../../src/capture/prove.ts';
import { XinuError } from '../../src/errors.ts';
import { readSchema, writeSchema } from '../../src/trackers/schema.ts';
import { type FieldDef, type Pattern, textOf } from '../../src/trackers/types.ts';

// A Wednesday.
const TODAY = '2027-03-10';
const RUNS: FieldDef[] = [
  { name: 'day', type: 'date' },
  { name: 'distance', type: 'number' },
  { name: 'minutes', type: 'number' },
];
const ran: Pattern = {
  words: ['ran|jogged|bin gelaufen', '{distance}'],
  slots: [{ field: 'distance', type: 'number', unit: 'km' }],
};
const ranIn: Pattern = {
  words: ['ran', '{distance}', 'in', '{minutes}'],
  slots: [...ran.slots, { field: 'minutes', type: 'number', unit: 'min' }],
};
const SPENT: FieldDef[] = [
  { name: 'day', type: 'date' },
  { name: 'what', type: 'text' },
  { name: 'amount', type: 'money' },
];
const amount = { field: 'amount', type: 'money' } as const;
const what = { field: 'what', type: 'text' } as const;
const coffee: Pattern = { words: ['coffee', '{amount}'], slots: [{ ...amount, unit: 'EUR' }] };
const paid: Pattern = { words: ['paid', '{what}', '{amount}'], slots: [what, amount] };
const eur = (minor: number): JsonObject => ({ minor, currency: 'EUR' });

const runs: Reading = { fields: RUNS, today: TODAY };
const spent: Reading = { fields: SPENT, today: TODAY };
const table = (p: Pattern, how: Reading, rows: Readonly<Record<string, Json>>): void => {
  for (const [said, row] of Object.entries(rows)) assert.deepEqual(readBy(p, said, how), row, said);
};
const km = (distance: number, day = TODAY): JsonObject => ({ distance, day });

test('capture.patterns: a sentence is a row, in figures and in words, with its unit and its day', () => {
  table(ran, runs, {
    'Ran 5k': km(5),
    'ran five k': km(5),
    'I just ran 5.2 km this morning!': km(5.2),
    'Ran 5,2 km 💪': km(5.2),
    'ran twenty-five kilometres': km(25),
    'ran twenty one km': km(21),
    'ran five and a half km': km(5.5),
    'ran five point two k': km(5.2),
    'ran half a kilometer': km(0.5),
    'ran a kilometre': km(1),
    'ran 800 m': km(0.8),
    'jogged 5 km yesterday': km(5, '2027-03-09'),
    'last night I ran 5k': km(5, '2027-03-09'),
    'ran 5k on Monday': km(5, '2027-03-08'),
    'ran 5k on Thursday': km(5, '2027-03-04'),
    'ran 5k 3 days ago': km(5, '2027-03-07'),
    'ran 5k on 3 March': km(5, '2027-03-03'),
    'ran 5k on the 3rd of March': km(5, '2027-03-03'),
    'ran 5k on December 24': km(5, '2026-12-24'),
    'ran 5k on 2027-02-28': km(5, '2027-02-28'),
    'Ich bin gelaufen: fünf Kilometer, gestern': km(5, '2027-03-09'),
  });
  table(ranIn, runs, {
    'ran 5k in 25 minutes': { ...km(5), minutes: 25 },
    'ran 10 km in an hour': { ...km(10), minutes: 60 },
  });
});

test('capture.patterns: an amount is read as people write and say it', () => {
  table(coffee, spent, {
    'coffee 4,20': { amount: eur(420), day: TODAY },
    'Coffee €4.20': { amount: eur(420), day: TODAY },
    'coffee - 4.20 euros': { amount: eur(420), day: TODAY },
    'coffee 4 euro 20': { amount: eur(420), day: TODAY },
    'coffee four twenty': { amount: eur(420), day: TODAY },
    'coffee 5 USD': { amount: { minor: 500, currency: 'USD' }, day: TODAY },
  });
  table(paid, spent, {
    'paid the plumber 240 euros': { what: 'plumber', amount: eur(24_000), day: TODAY },
    'I paid Beta Garden Works 1,200.50 € yesterday': {
      ...{ what: 'Beta Garden Works', amount: eur(120_050), day: '2027-03-09' },
    },
    'paid rent 5k eur': { what: 'rent', amount: eur(500_000), day: TODAY },
    'paid rent 1.200 eur': { what: 'rent', amount: eur(120_000), day: TODAY },
    // No currency is said, and none is known.
    'paid the plumber 240': null,
  });
  const known = { ...spent, currencies: new Set(['EUR']) };
  table(paid, known, {
    'paid the plumber 240': { what: 'plumber', amount: eur(24_000), day: TODAY },
    'paid rent 5k': { what: 'rent', amount: eur(500_000), day: TODAY },
  });
  // A dollar is that of many countries.
  assert.equal(readBy(paid, 'paid Tom 20 dollars', known), null);
});

test('capture.patterns: whatever is left over, asks, denies or lies ahead is no row', () => {
  const none = [
    ...['ran 5k?', 'did I run 5k', 'how often have I ran 5k', 'have I ran 5k', 'ran 5k, right?'],
    ...[
      'ran 5k with Sam',
      'ran 5k and always log my runs like this',
      "didn't ran 5k",
      'not ran 5k',
      'ran 5k ❌',
    ],
    ...[
      'ran about 5k',
      'ran 5k tomorrow',
      'ran 5',
      'ran 5 miles',
      'ran 5k 3k',
      'ran',
      '5k',
      'ran 5k on 12 March 2027',
    ],
    ...[
      'ran -5k',
      'ran 5-6k',
      'Ran 5k. Paid the plumber 240 euros',
      'ran 5k on Wednesday',
      'show me I ran 5k',
    ],
    `I ran 5k ${'just '.repeat(40)}`,
  ];
  for (const said of none) assert.equal(readBy(ran, said, runs), null, said);
  for (const said of ['paid nothing 5 euros', 'paid if the plumber comes 240 euros', 'paid 5 euros'])
    assert.equal(readBy(paid, said, spent), null, said);
  // The place of a name takes what stands there as it is, so nothing else may stand in it (R-689).
  for (const said of [
    ...['paid lunch, call Ana 12 euros', 'paid lunch: call Ana 12 euros'],
    'paid parking cancel the taxi 18 euros',
  ])
    assert.equal(readBy(paid, said, spent), null, said);
});

test('capture.patterns: a number that can be two is the one of the usual size, and without one it is none', () => {
  const steps: Pattern = {
    ...{ words: ['walked'], slots: [{ field: 'steps', type: 'number', unit: 'steps' }] },
  };
  const how: Reading = { fields: [{ name: 'steps', type: 'number' }], today: TODAY };
  assert.equal(readBy(steps, 'walked 10,500 steps', how), null);
  const before = (): number[] => [9_000, 12_000, 8_000];
  assert.deepEqual(readBy(steps, 'walked 10,500 steps', { ...how, before }), { steps: 10_500 });
  assert.deepEqual(readBy(steps, 'walked ten thousand five hundred steps', how), { steps: 10_500 });
});

test('capture.patterns: only what reads the own sentence into the same row is kept, and nothing that a look-alike fits', () => {
  const how = { ...spent, currencies: new Set(['EUR']) };
  const kept = (patterns: Pattern[], sentence: string, row: JsonObject, of: Reading = runs): string[] =>
    proved(patterns, { sentence, row, how: of }).map((p) => p.words.join(' '));
  assert.deepEqual(kept([ran], 'Ran 5k', { distance: 5 }), [ran.words.join(' ')]);
  assert.deepEqual(kept([ran], 'Ran 5k', { distance: 50 }), [], 'another number');
  assert.deepEqual(kept([ran], 'Ran 5k', { distance: 5, minutes: 30 }), [], 'more than was said');
  assert.deepEqual(kept([ran], 'Ran 5k with Sam', { distance: 5 }), [], 'less than was said');
  // It would make a row of a plan.
  const plan: Pattern = { ...ran, words: ['ran|run', '{distance}'] };
  assert.deepEqual(kept([plan, ran], 'Ran 5k', { distance: 5 }), [ran.words.join(' ')]);
  const wide: Pattern = { words: ['{what}', 'at|for', '{amount}'], slots: [what, amount] };
  assert.deepEqual(kept([wide], 'Pizza for 12 euros', { what: 'Pizza', amount: eur(1_200) }, how), []);
});

test('capture.hint: each example that the hint shows a model is taken by code as it stands', () => {
  const examples = [...HOW.matchAll(/tool_call (\{.*?\})(?=\. )/g)].map(
    (m) =>
      (JSON.parse(m[1] ?? '') as { args: { fields: FieldDef[]; row: JsonObject; capture: Pattern[] } }).args,
  );
  assert.equal(examples.length, HOW.split('"capture":').length - 1);
  assert.ok(examples.length > 0);
  for (const { fields, row, capture } of examples)
    for (const p of capture)
      for (const word of (p.words[0] ?? '').split('|')) {
        const sentence = `${word} ${textOf(row['distance'])} km`;
        assert.deepEqual(proved([p], { sentence, row, how: { fields, today: TODAY } }), [p], sentence);
      }
});

const refused = (capture: Json, field = 'capture'): void => {
  const top = field === 'capture' ? { capture } : { ends: capture };
  const text = JSON.stringify({
    fields: [...RUNS, ...SPENT.slice(1)],
    key: ['day'],
    writers: ['atlas'],
    ...top,
  });
  assert.throws(
    () => readSchema(text),
    (e) => e instanceof XinuError && e.details?.['field'] === field,
    JSON.stringify(capture),
  );
};
test('capture.patterns: a file keeps its patterns and its end, and says what is none', () => {
  const schema = readSchema(
    JSON.stringify({
      ...{ fields: RUNS, key: ['day'], writers: ['atlas'], capture: [ran, ranIn] },
      ends: { goal: { field: 'distance', op: 'gte', value: 100 } },
    }),
  );
  assert.deepEqual(schema.capture, [ran, ranIn]);
  assert.deepEqual(readSchema(writeSchema(schema)), schema);
  assert.doesNotMatch(writeSchema(readSchema('{fields: [{name: a, type: text}], key: [a]}')), /capture|ends/);

  refused(Array.from({ length: 6 }, () => ran as unknown as Json));
  refused([{ words: [], slots: [] }]);
  refused([{ words: ['ran'], slots: [{ field: 'nobody', type: 'number' }] }]);
  refused([{ words: ['ran'], slots: [{ field: 'distance', type: 'text' }] }]);
  refused([{ words: ['ran'], slots: [...ran.slots, ...ran.slots] as unknown as Json }]);
  refused([{ words: ['ran', '{minutes}'], slots: ran.slots as unknown as Json }]);
  refused([{ words: ['{distance}'], slots: ran.slots as unknown as Json }]);
  refused([{ words: ['the', '{distance}'], slots: ran.slots as unknown as Json }]);
  refused([{ words: ['ran'], slots: [], more: 1 }]);
  for (const ends of [{ on: '2027-13-01' }, { silence: false }, { on: TODAY, silence: true }, 'soon'])
    refused(ends, 'ends');
  refused({ goal: { field: 'what', op: 'gte', value: 1 } }, 'ends');
});
