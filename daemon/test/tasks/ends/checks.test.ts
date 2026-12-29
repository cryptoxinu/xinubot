import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLeftOut, isWithin, mended, missingOf, rulesAt } from '../../../src/tasks/ends/checks.ts';
import { ruleLines } from '../../../src/tasks/ends/lines.ts';
import { measureOf } from '../../../src/tasks/ends/measure.ts';
import type { Result, ResultRow } from '../../../src/tasks/ends/rows.ts';
import type { SourceRow } from '../../../src/tasks/plan-types.ts';
import type { RuleCheck, TaskJson, TaskSource } from '../../../src/tasks/schema/types.ts';
import { checkFor } from '../../../src/tasks/teach/checks.ts';
import { TASK_ID } from '../words.ts';

// At the end every rule is kept, broken by something, or not checked. What code cannot tell is never called kept.

const SOURCES: TaskSource[] = [
  { id: 'kestrel', label: 'Kestrel', origin: 'https://kestrel.example', route: 'browser' },
  { id: 'wayline', label: 'Wayline', origin: 'https://wayline.example', route: 'browser', items: ['itm_1'] },
];
type Given = string | [string, RuleCheck];
const taskOf = (rules: readonly Given[], form: TaskJson['result']['form'] = 'table'): TaskJson => ({
  ...{
    v: 1,
    id: TASK_ID,
    name: 'trips',
    title: 'Trips',
    when: 'trips',
    notFor: [],
    inputs: [],
    sources: SOURCES,
  },
  ...{ steps: [], exact: false, result: { form }, madeBy: 'owner', taughtAt: '2026-01-01T00:00:00.000Z' },
  rules: rules.map((r, i) => {
    const [words, check] = typeof r === 'string' ? [r, checkFor(r, SOURCES)] : r;
    const from = { messageId: 'msg_1', start: 0, end: words.length };
    return { id: `r${i + 1}`, words, from, ...(check === undefined ? {} : { check }) };
  }),
});
let n = 0;
const row = (fields: Record<string, string>, more: Partial<ResultRow> = {}): ResultRow => ({
  ...{ id: `row${(n += 1)}`, source: 'kestrel', kind: 'flight', fields, ...more },
});
const resultOf = (...rows: ResultRow[]): Result => ({ rows, fields: ['price'] });
const codes = new Set(['wayline']);
const READ: SourceRow[] = SOURCES.map(({ id }) => ({ id, state: 'read', rows: 1 }));
const at = (task: TaskJson, result: Result | null, sources: readonly SourceRow[] = READ): string[] =>
  rulesAt(task, { result, sources, codes }).map((r) => `${r.state}${r.by === undefined ? '' : `: ${r.by}`}`);

test('ends: a figure is read only where it is one, of the whole, and exact', () => {
  for (const [said, field, value, unit] of [
    ['241 EUR', 'price', 241, 'EUR'],
    ['€1.200,50', 'price', 1200.5, 'EUR'],
    ['$1,200.50', 'price', 1200.5, 'USD'],
    ['900 SEK', 'price', 900, 'SEK'],
    ['9h 30m', 'duration', 570, 'min'],
    ['9h30', 'duration', 570, 'min'],
    ['1 day 2 hours', 'duration', 1560, 'min'],
    ['1.2 km', 'distance', 1200, 'm'],
    ['4.5 stars', 'rating', 4.5, ''],
    ['4.5/5', 'rating', 4.5, ''],
    ['nonstop', 'stops', 0, ''],
    ['2 stops', 'stops', 2, ''],
  ] as const)
    assert.deepEqual(measureOf(said, field), { value, unit }, said);
  for (const said of [
    ...[
      '120 EUR per night',
      '120 EUR/night',
      '120 EUR a person',
      '120 EUR each',
      '60 € pro Nacht',
      '120 EUR pp',
    ],
    ...[
      'from 200 EUR',
      '200-300 EUR',
      'about 200 EUR',
      '200 EUR plus taxes',
      'C$900',
      '9.1/10',
      '2 x 120 EUR',
    ],
    ...['', 'sold out', '4.5 (120 reviews)'],
  ])
    assert.equal(measureOf(said, 'price'), null, said);
});

test('ends: a limit is held only against the same field, the same currency and the price of the whole', () => {
  const most: Extract<RuleCheck, { kind: 'limit' }> = {
    kind: 'limit',
    field: 'price',
    op: 'max',
    value: '900 EUR',
  };
  const least = { ...most, op: 'min' } as const;
  for (const [r, max, min] of [
    [row({ price: '899.99 EUR' }), 'yes', 'no'],
    [row({ price: '900 EUR' }), 'yes', 'yes'],
    [row({ price: '900.01 EUR' }), 'no', 'yes'],
    [row({ fare: '950 EUR' }), 'no', 'yes'],
    [row({ price: '800 USD' }), 'unknown', 'unknown'],
    [row({ price: '950 USD' }), 'unknown', 'unknown'],
    [row({ price: '120 EUR per night' }), 'unknown', 'unknown'],
    [row({ price: '1200 EUR per night' }), 'unknown', 'unknown'],
    [row({ price: '800' }), 'unknown', 'unknown'],
    [row({}), 'unknown', 'unknown'],
    // The whole price counts, and one without the taxes can only grow.
    [row({ price: '120 EUR' }, { total: { amount: '960', currency: 'EUR', taxes: 'in' } }), 'no', 'yes'],
    [row({}, { total: { amount: '850', currency: 'EUR', taxes: 'before' } }), 'unknown', 'unknown'],
    [row({}, { total: { amount: '950', currency: 'EUR', taxes: 'unknown' } }), 'no', 'yes'],
  ] as const)
    assert.deepEqual([isWithin(r, most), isWithin(r, least)], [max, min], JSON.stringify(r));
  // No currency is named, so it holds in whichever there is. Ten of what, nobody has said.
  assert.equal(isWithin(row({ price: '950 USD' }), { ...most, value: '900' }), 'no');
  const ten = { kind: 'limit', field: 'duration', op: 'max', value: '10' } as const;
  assert.equal(isWithin(row({ duration: '9h 30m' }), ten), 'unknown');
  const stars = { kind: 'limit', field: 'rating', op: 'min', value: '4' } as const;
  assert.equal(isWithin(row({ stars: '4.5 stars' }), stars), 'yes');
  assert.equal(isWithin(row({ rating: '8.9/10' }), stars), 'unknown');
});

test('ends: what is left out by a word is what has the thing, and not what says that it has none', () => {
  const stop: Extract<RuleCheck, { kind: 'leave_out' }> = {
    kind: 'leave_out',
    field: 'stops',
    op: 'has',
    value: 'stop',
  };
  for (const [said, is] of [
    ['1 stop', 'yes'],
    ['2 stops', 'yes'],
    ['nonstop', 'no'],
    ['non-stop', 'no'],
    ['no stops', 'no'],
    ['0 stops', 'no'],
    ['direct', 'no'],
  ] as const)
    assert.equal(isLeftOut(row({ stops: said }), stop), is, said);
  assert.equal(isLeftOut(row({}), stop), 'unknown');
  const over = { kind: 'leave_out', field: 'price', op: 'gt', value: '300 EUR' } as const;
  assert.equal(isLeftOut(row({ price: '301 EUR' }), over), 'yes');
  assert.equal(isLeftOut(row({ price: '300 EUR' }), over), 'no');
  assert.equal(isLeftOut(row({ price: '301 USD' }), over), 'unknown');
  const cabin = { kind: 'leave_out', field: 'cabin', op: 'eq', value: 'Basic' } as const;
  assert.equal(isLeftOut(row({ cabin: 'basic' }), cabin), 'yes');
  assert.equal(isLeftOut(row({ cabin: 'basic' }), { ...cabin, op: 'ne' }), 'no');
});

test('ends: code leaves out, orders and adds what the rules say, and says so', () => {
  const [dear, cheap, middle, abroad] = [
    row({ price: '500 EUR', stops: 'nonstop' }),
    row({ price: '200 EUR', stops: 'nonstop' }),
    row({ price: '300 EUR', stops: '1 stop' }),
    row({ price: '100 USD', stops: 'nonstop' }),
  ];
  const [car] = [row({ price: '40 EUR' }, { kind: 'car' })];
  const task = taskOf([
    ['Leave out flights with a stop.', { kind: 'leave_out', field: 'stops', op: 'has', value: 'stop' }],
    ['Cheapest first.', { kind: 'order', by: [{ field: 'price', dir: 'asc' }] }],
    ['Always show the duration.', { kind: 'must_show', field: 'duration' }],
  ]);
  const { result, said } = mended(task, resultOf(abroad, dear, car, middle, cheap));
  // The other currency stands last of its kind: nobody knows what it comes to.
  assert.deepEqual(result.rows, [cheap, dear, abroad, car]);
  assert.deepEqual(result.fields, ['price', 'duration']);
  assert.deepEqual(said, [
    { rule: 'r1', did: 'left_out', words: 'left out 1 row by your rule' },
    { rule: 'r3', did: 'added', words: 'added a column for duration by your rule' },
    { rule: 'r2', did: 'ordered', words: 'put in order by your rule' },
  ]);
  // Done once more, nothing changes and nothing is said.
  assert.deepEqual(mended(task, result), { result, said: [] });
  // The car says nothing of stops, so whether it has one is not known.
  assert.deepEqual(at(task, result), [
    'not_checked: no stops given at Kestrel',
    'not_checked: no price to compare at Kestrel (100 USD)',
    'broken: no duration at Kestrel',
  ]);
});

test('ends: of two rules on the order the later one orders first, and both are kept', () => {
  const by = (field: string, dir: 'asc' | 'desc'): RuleCheck => ({ kind: 'order', by: [{ field, dir }] });
  const task = taskOf([
    ['Cheapest first.', by('price', 'asc')],
    ['Best rated on top.', by('rating', 'desc')],
  ]);
  const [a, b, c] = [
    row({ price: '3 EUR', rating: '5' }),
    row({ price: '2 EUR', rating: '4' }),
    row({ price: '1 EUR', rating: '5' }),
  ];
  const { result } = mended(task, resultOf(a, b, c));
  assert.deepEqual(result.rows, [c, a, b]);
  assert.deepEqual(at(task, result), ['kept', 'kept']);
  assert.deepEqual(at(task, resultOf(a, b, c)), ['broken: another order', 'broken: another order']);
});

test('ends: a rule is kept only when code has looked at all of it', () => {
  const task = taskOf([
    'Never above 900 euros.',
    'Never book anything.',
    'Be quick about it.',
    'Never book anything, and stay under 10 hours.',
  ]);
  assert.deepEqual(
    at(task, resultOf(row({ price: '950 EUR' }), row({ price: '800 EUR' }, { source: 'wayline' }))),
    ['broken: Kestrel (950 EUR)', 'kept', 'not_checked', 'not_checked: all but 10 hours'],
  );
  assert.equal(at(task, resultOf(row({ price: '800 EUR' })))[0], 'kept');
  assert.equal(
    at(task, resultOf(row({ price: '90 EUR per night' })))[0],
    'not_checked: no price to compare with it at Kestrel (90 EUR per night)',
  );
  // A dearer row breaks it, whatever another row leaves open.
  assert.match(
    at(task, resultOf(row({ price: '90 EUR a night' }), row({ price: '901 EUR' })))[0] ?? '',
    /^broken/,
  );
  assert.equal(at(task, null)[0], 'not_checked: the answer has no rows that I can check');
});

test('ends: every place and every code is in the result, or it says why it is not', () => {
  const all = taskOf([
    ['Check them all.', { kind: 'sources_all' }],
    ['Try every code.', { kind: 'codes_all' }],
  ]);
  const [kestrel, coded] = [
    row({ price: '1 EUR' }),
    row({ price: '1 EUR' }, { source: 'wayline', code: 'yes' }),
  ];
  assert.deepEqual(at(all, resultOf(kestrel, coded)), ['kept', 'kept']);
  assert.deepEqual(at(all, resultOf(kestrel, { ...coded, code: 'no' })), ['kept', 'kept']);
  assert.deepEqual(at(all, resultOf(kestrel, { ...coded, code: 'unknown' })), [
    'kept',
    'not_checked: whether the code was taken at Wayline',
  ]);
  const [read, open, refused]: SourceRow[] = [
    { id: 'kestrel', state: 'read', rows: 1 },
    { id: 'wayline', state: 'searching', rows: 0 },
    { id: 'wayline', state: 'blocked', why: 'blocked', rows: 0 },
  ];
  assert.ok(read !== undefined && open !== undefined && refused !== undefined);
  assert.deepEqual(at(all, resultOf(kestrel), [read, open]), ['broken: Wayline', 'broken: Wayline']);
  assert.deepEqual(at(all, resultOf(kestrel), [read]), ['broken: Wayline', 'broken: Wayline']);
  assert.deepEqual(at(all, resultOf(kestrel), [read, refused]), ['kept', 'kept']);
  // Of a comparison this is asked without a rule.
  const bare = { result: resultOf(kestrel), sources: [read, open], codes };
  assert.deepEqual(missingOf(taskOf([], 'comparison'), bare), ['Wayline', 'Wayline']);
  assert.deepEqual(missingOf(taskOf([], 'text'), bare), []);
  const places = taskOf([['Check them all.', { kind: 'sources_all' }]], 'comparison');
  assert.deepEqual(missingOf(places, { ...bare, sources: READ }), ['Wayline']);
  assert.deepEqual(missingOf(places, { ...bare, sources: READ, codes: new Set() }), []);
});

test('ends: the lines on the rules name what was broken and what nobody checked, and count only what was kept', () => {
  const { rules } = taskOf([
    'Never book anything.',
    'Never above 900 euros.',
    'Be nice.',
    'Never send anything.',
  ]);
  const lines = ruleLines(rules, [
    { id: 'r1', state: 'kept' },
    { id: 'r2', state: 'broken', by: 'Kestrel (950 EUR)' },
    { id: 'r4', state: 'kept' },
  ]);
  assert.deepEqual(
    lines.map((l) => l.text),
    [
      'Not kept: "Never above 900 euros", by Kestrel (950 EUR).',
      'Not checked by code: "Be nice".',
      'Your 2 rules kept',
    ],
  );
  assert.deepEqual(lines.at(-1)?.rules, ['r1', 'r4']);
  assert.deepEqual(ruleLines(rules.slice(0, 1), [{ id: 'r1', state: 'kept' }])[0]?.text, 'Your rule kept');
  assert.deepEqual(ruleLines([], []), []);
});

test('ends: a number that the check itself leaves out is looked at, and any other in the rule is not', () => {
  const stops = (op: 'eq' | 'gt' | 'has', value: string): RuleCheck => ({
    ...{ kind: 'leave_out', field: 'stops', op, value },
  });
  const stateOf = (words: string, check: RuleCheck): string | undefined =>
    at(taskOf([[words, check]]), resultOf(row({ price: '200 EUR', stops: '1 stop' })))[0];
  for (const check of [stops('eq', '2'), stops('has', '2 stops'), stops('gt', '1')])
    assert.equal(stateOf('Leave out anything with 2 stops.', check), 'kept', JSON.stringify(check));
  assert.equal(stateOf('Leave out anything with two stops.', stops('eq', '2')), 'kept');
  assert.equal(
    stateOf('Leave out anything with 2 stops.', stops('gt', '2')),
    'not_checked: all but 2',
    'what it leaves out begins above it',
  );
  assert.equal(
    stateOf('Leave out anything with 2 stops or with 3 stars.', stops('eq', '2')),
    'not_checked: all but 3',
  );
});
