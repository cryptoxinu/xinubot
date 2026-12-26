import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Rule, Scalar, View, Worked } from '@xinu/proto';
import { cardBlocks, sayUnshown, standing } from '../../src/views/cut.ts';
import { derive, sayLack, sayMissing, sayValue } from '../../src/views/derive.ts';
import { fallbackOf } from '../../src/views/fallback.ts';
import { amountOf, sayAmount, saySpan } from '../../src/views/numbers.ts';
import { bareView, fixtures, viewOf } from './support.ts';

const worked = (rule: Rule, rows: object[], field?: string, more: Partial<Worked> = {}): Worked => {
  const of = { block: 'list', ...(field === undefined ? {} : { field }) };
  const view = viewOf([
    { type: 'stat', value: { rule, of, ...more } },
    { type: 'list', rows: rows.map((r) => ({ title: 'x', ...r })) },
  ]);
  const { view: out, faults } = derive(view);
  assert.deepEqual(faults, []);
  const [stat] = out.blocks;
  assert.ok(stat?.type === 'stat' && typeof stat.value === 'object');
  return stat.value;
};
const result = (...given: Parameters<typeof worked>): Scalar | undefined => worked(...given).result;
const faultOf = (rule: Rule, rows: object[], field?: string): string | undefined =>
  derive(
    viewOf([
      { type: 'stat', value: { rule, of: { block: 'list', ...(field === undefined ? {} : { field }) } } },
      { type: 'list', rows: rows.map((r) => ({ title: 'x', ...r })) },
    ]),
  ).faults[0]?.code;
const cells = (...n: (number | string | null)[]): object[] =>
  n.map((v) => (v === null ? {} : { cells: { n: v } }));
/** The same, a day apart, oldest first. */
const daily = (...n: number[]): object[] => n.map((v, i) => ({ at: `2027-03-0${i + 1}`, cells: { n: v } }));

test('view.derive: the drawn views come out as they are stored', () => {
  assert.equal(fixtures.length, 17);
  for (const { file, now, view } of fixtures) {
    const again = derive(bareView(view), {}, now.slice(0, 10));
    assert.deepEqual(again.faults, [], file);
    assert.deepEqual(again.view, view, file);
  }
});

test('view.derive: each rule on whole rows', () => {
  assert.equal(result('count', cells(1, 2, 3)), 3);
  assert.equal(result('sum', cells(0.1, 0.2), 'n'), 0.3);
  assert.equal(result('mean', cells(1, 2, 6), 'n'), 3);
  assert.equal(result('sum', [{ end: 2 }, { end: 3 }]), 5);
  assert.equal(result('min', cells(4, -1, 9), 'n'), -1);
  assert.equal(result('max', cells(4, -1, 9), 'n'), 9);
  assert.equal(result('last', daily(4, -1, 9), 'n'), 9);
  assert.equal(result('change', daily(200, 150, 230), 'n'), 30);
  assert.equal(result('change', daily(200, 150, 230), 'n', { as: 'percent' }), 15);
  assert.equal(result('share', cells(1, 3), 'n', { where: { field: 'n', atLeast: 2 } }), 75);
});

test('view.derive: a gap is left out of the number and counted beside it', () => {
  assert.deepEqual(worked('sum', cells(1, null, 3), 'n'), {
    rule: 'sum',
    of: { block: 'list', field: 'n' },
    result: 4,
    missing: 1,
  });
  assert.equal(worked('mean', cells(1, null, 3), 'n').result, 2);
  assert.equal(worked('max', cells(1, null, 3), 'n').missing, 1);
  assert.equal(worked('sum', cells(1, 'not known'), 'n').missing, 1);
  // A short sum beside a row that shows an amount would be a lie.
  assert.equal(faultOf('sum', cells(1, '42,000 pts + 96'), 'n'), 'unclear_number');
});

test('view.derive: no rows give a zero that is true, or nothing at all', () => {
  assert.equal(result('count', []), 0);
  assert.equal(result('sum', [], 'n'), 0);
  assert.equal(result('booked', []), 0);
  assert.equal(result('nights', []), 0);
  assert.deepEqual([worked('progress', []).result, worked('progress', []).total], [0, 0]);
  for (const rule of ['mean', 'min', 'max', 'last', 'share', 'change', 'free_from'] as const) {
    assert.equal(result(rule, [], 'n'), undefined, rule);
  }
  assert.equal(result('share', cells(0, 0), 'n'), undefined);
  assert.equal(result('change', daily(0, 5), 'n', { as: 'percent' }), undefined);
});

test('view.derive: two currencies and two ways to say a time are a fault and never a sum', () => {
  assert.equal(faultOf('sum', cells('12 EUR', '9 USD'), 'n'), 'mixed_units');
  assert.equal(faultOf('max', cells('12 EUR', '9 USD'), 'n'), 'mixed_units');
  assert.equal(worked('sum', cells('12 EUR', '9.50 EUR'), 'n').unit, 'EUR');
  const zones = [
    { at: '2027-03-11T10:00Z', until: '2027-03-11T11:00Z' },
    { at: '2027-03-11T10:30', until: '2027-03-11T12:00' },
  ];
  assert.equal(faultOf('booked', zones), 'mixed_zones');
  assert.equal(faultOf('sum', cells('some', 'more'), 'n'), 'no_numbers');
  assert.equal(faultOf('sum', cells(1), 'price'), 'no_such_field');
});

test('view.derive: the hours booked count what overlaps once, across zones and past midnight', () => {
  const at = (a: string, b?: string): object => ({ at: a, ...(b === undefined ? {} : { until: b }) });
  assert.equal(result('booked', [at('10:00', '11:00'), at('10:30', '12:00'), at('14:00', '14:15')]), 135);
  assert.equal(result('booked', [at('23:30', '00:30')]), 60);
  assert.equal(worked('booked', [at('10:00', '11:00'), at('12:00')]).missing, 1);
  const flight = at('2027-03-12T07:10+00:00', '2027-03-12T11:00+02:00');
  assert.equal(result('booked', [flight]), 110);
  assert.equal(
    result('free_from', [at('10:00', '11:00'), at('09:00', '18:30'), at('17:00', '18:00')]),
    '18:30',
  );
});

test('view.derive: nights and days are counted from dates, each once', () => {
  const stay = [
    { at: '2027-03-12', until: '2027-03-15' },
    { at: '2027-03-15', until: '2027-03-19' },
  ];
  assert.equal(result('nights', stay), 7);
  assert.equal(result('days', stay), 8);
  assert.equal(result('nights', [...stay, { at: '2027-03-13', until: '2027-03-14' }]), 7);
  assert.equal(result('days', [{ at: '2027-03-28', until: '2027-03-29' }]), 2);
  const turned = [{ at: '2027-03-20', until: '2027-03-01' }];
  assert.deepEqual([result('nights', turned), result('days', turned)], [0, 0]);
});

test('view.derive: twelve rows from the year 1000 to 9999 under ten rules take no longer than any others', () => {
  const ages = Array.from({ length: 12 }, () => ({ title: 'x', at: '1000-01-01', until: '9999-12-31' }));
  const view = viewOf([
    ...Array.from({ length: 10 }, (_, i) => ({
      type: 'stat',
      id: `s${i}`,
      value: { rule: i % 2 === 0 ? 'nights' : 'days', of: { block: 'list' } },
    })),
    { type: 'list', rows: ages },
  ]);
  // The time of the processor, so that a busy machine changes nothing; the least of three, after the first.
  const times = [0, 1, 2, 3].map(() => {
    const began = process.cpuUsage();
    const [first, second] = derive(view).view.blocks;
    const used = process.cpuUsage(began);
    assert.ok(first?.type === 'stat' && typeof first.value === 'object' && second?.type === 'stat');
    assert.equal(first.value.result, 3_287_181);
    assert.ok(typeof second.value === 'object');
    assert.equal(second.value.result, 3_287_182);
    return (used.user + used.system) / 1000;
  });
  assert.ok(Math.min(...times) < 50, `${Math.min(...times)} ms`);
});

test('view.derive: the last and the change go by the date of the rows, however they stand', () => {
  const rows = [
    { at: '2027-03-11', cells: { n: 6 } },
    { at: '2027-03-02', cells: { n: 5 } },
    { at: '2027-03-09', cells: { n: 3 } },
  ];
  assert.equal(result('last', rows, 'n'), 6);
  assert.equal(result('change', rows, 'n'), 1);
  assert.equal(result('min', rows, 'at'), '2027-03-02');
  assert.equal(result('max', rows, 'n', { show: 'at' }), '2027-03-11');
});

test('view.derive: columns of a share, a sum and a score are filled by code', () => {
  const view = viewOf([
    {
      type: 'table',
      columns: [
        { key: 'name', title: 'Name' },
        { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
        { key: 'fees', title: 'Fees', kind: 'money', unit: 'EUR' },
        { key: 'total', title: 'Total', kind: 'sum', of: ['price', 'fees'] },
        { key: 'part', title: 'Part', kind: 'share', of: ['total'] },
        {
          key: 'fit',
          title: 'Fit',
          kind: 'score',
          parts: [{ field: 'total', control: 'slider', good: 'low' }],
        },
      ],
      rows: [
        { cells: { name: 'a', price: 10, fees: 5, total: 99 } },
        { cells: { name: 'b', price: 40, fees: 5 } },
      ],
    },
    { type: 'slider', label: 'Price', min: 0, max: 10, value: 5 },
  ]);
  const [table] = derive(view).view.blocks;
  assert.ok(table?.type === 'table');
  assert.deepEqual(
    table.rows.map((r) => r.cells),
    [
      { name: 'a', price: 10, fees: 5, total: 15, part: 25, fit: 100 },
      { name: 'b', price: 40, fees: 5, total: 45, part: 75, fit: 0 },
    ],
  );
});

/** Three offers, and nobody knows the fees of the one that looks cheapest. */
const OFFERS = viewOf([
  { type: 'stat', id: 'all', value: { rule: 'sum', of: { block: 't', field: 'total' } }, unit: 'EUR' },
  { type: 'stat', id: 'best', value: { rule: 'min', of: { block: 't', field: 'total' }, show: 'name' } },
  { type: 'stat', id: 'mean', value: { rule: 'mean', of: { block: 't', field: 'total' } } },
  { type: 'stat', id: 'left', value: { rule: 'left', a: 100, b: 't.a.total' } },
  {
    ...{ type: 'table', id: 't', sort: 'total', total: ['total'] },
    columns: [
      { key: 'name', title: 'Name' },
      { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
      { key: 'fees', title: 'Fees, EUR', kind: 'money', unit: 'EUR' },
      { key: 'total', title: 'Total', kind: 'sum', unit: 'EUR', of: ['price', 'fees'] },
      { key: 'part', title: 'Part', kind: 'share', of: ['total'] },
      { key: 'fit', title: 'Fit', kind: 'score', parts: [{ field: 'total', good: 'low' }] },
    ],
    rows: [
      { id: 'a', cells: { name: 'a', price: 10 } },
      { id: 'b', cells: { name: 'b', price: 40, fees: 5 } },
      { id: 'c', cells: { name: 'c', price: 30, fees: 0 } },
    ],
  },
  { type: 'chart', id: 'bars', kind: 'bars', rows: 't', by: 'name', series: [{ name: 'T', field: 'total' }] },
]);

test('view.derive: an empty cell is not known and never 0, and a sum in a row says what it lacks', () => {
  const { view, faults } = derive(OFFERS);
  const table = view.blocks.find((b) => b.type === 'table');
  assert.ok(table);
  assert.deepEqual(faults, []);
  assert.deepEqual(
    table.rows.map((r) => [r.cells['total'], sayLack(table, r.cells, 'total')]),
    [
      [10, 'fees not known'],
      [45, ''],
      // Whoever means none writes 0.
      [30, ''],
    ],
  );
  assert.equal(sayMissing(table.foot?.[0], view), '1 total not known');
  assert.equal(table.foot?.[0]?.result, 85);
});

test('view.derive: no row is best, first or cheapest because a part of it is not known', () => {
  const { view } = derive(OFFERS);
  const said = view.blocks.flatMap((b) =>
    b.type === 'stat' ? [[b.id, sayValue(b.value), sayMissing(b.value, view)]] : [],
  );
  assert.deepEqual(said, [
    ['all', '85 EUR', '1 total not known'],
    ['best', 'c', '1 total not known'],
    ['mean', '37.50 EUR', '1 total not known'],
    ['left', '90 EUR', '1 not known'],
  ]);
  const table = view.blocks.find((b) => b.type === 'table');
  const chart = view.blocks.find((b) => b.type === 'chart');
  assert.ok(table && chart);
  assert.deepEqual(
    table.rows.map((r) => [r.cells['fit'], r.cells['part']]),
    [
      // The share of a whole that nobody knows is not known either.
      [undefined, undefined],
      [0, undefined],
      [100, undefined],
    ],
  );
  assert.deepEqual(chart.series[0]?.values, [null, 45, 30]);
  assert.deepEqual(
    standing(view, table).map((s) => s.row['id']),
    ['c', 'b', 'a'],
  );
  const state = { 't:where': { field: 'total', atMost: 40 } };
  assert.deepEqual(
    standing(view, table, state).map((s) => s.row['id']),
    ['c'],
  );
  assert.match(fallbackOf({ ...view, lead: 't' }), /a: 10 EUR, 10 EUR \(fees not known\)/);
});

test('view.derive: a sum of sums lacks what these lack', () => {
  const { view } = derive(
    viewOf([
      {
        type: 'table',
        columns: [
          { key: 'all', title: 'All', kind: 'sum', of: ['ride', 'x', 'food'] },
          { key: 'ride', title: 'Ride', kind: 'sum', of: ['ticket', 'seat'] },
          { key: 'ticket', title: 'Ticket' },
          { key: 'seat', title: 'Seat' },
          { key: 'food', title: 'Food' },
          { key: 'x', title: 'VAT' },
        ],
        rows: [
          { cells: { ticket: 8, food: 2, x: 1 } },
          { cells: { ticket: 8, seat: 1 } },
          { cells: { food: 3 } },
        ],
      },
    ]),
  );
  const [table] = view.blocks;
  assert.ok(table?.type === 'table');
  assert.deepEqual(
    table.rows.map((r) => [r.cells['all'], sayLack(table, r.cells, 'all')]),
    [
      [11, 'seat not known'],
      [9, 'VAT, food not known'],
      [3, '3 not known'],
    ],
  );
});

test('view.derive: moving a slider ranks anew from the rows of the view alone', () => {
  const pumps = fixtures.find((f) => f.file.startsWith('08'))?.view as View;
  const best = (state: object): string => {
    const [stat] = derive(pumps, { ...state }).view.blocks;
    return stat?.type === 'stat' ? sayValue(stat.value) : '';
  };
  assert.equal(best({}), 'Nordwind 8');
  assert.equal(best({ w_price: 100, w_quiet: 0, w_run: 0 }), 'Volta M');
  assert.equal(best({ w_price: 0, w_quiet: 100, w_run: 0 }), 'Tarn Eco');
});

test('view.derive: the dots of a week and the bars of a chart come from the rows', () => {
  const view = viewOf([
    {
      type: 'list',
      id: 'runs',
      rows: [
        { title: 'c', at: '2027-03-11T07:00', cells: { km: 8 } },
        { title: 'a', at: '2027-03-08', cells: { km: 5 } },
        { title: 'b', at: '2027-03-11', cells: { km: 3 } },
      ],
    },
    { type: 'calendar', kind: 'month', rows: 'runs', field: 'km' },
    { type: 'chart', kind: 'bars', rows: 'runs', by: 'at', series: [{ name: 'Distance', field: 'km' }] },
  ]);
  const [, month, chart] = derive(view).view.blocks;
  assert.ok(month?.type === 'calendar' && chart?.type === 'chart');
  assert.deepEqual(month.marks, ['2027-03-08', '2027-03-11']);
  assert.deepEqual(month.values, [
    { day: '2027-03-08', value: 5 },
    { day: '2027-03-11', value: 8 },
  ]);
  assert.deepEqual(chart.x, ['2027-03-08', '2027-03-11', '2027-03-11T07:00']);
  assert.deepEqual(chart.series[0]?.values, [5, 3, 8]);
});

test('view.derive: a value that stands on another is worked out after it, and one that goes round is a fault', () => {
  const chain = derive(
    viewOf([
      { type: 'stat', value: { rule: 'sum', of: { block: 'list', field: 'end' } } },
      {
        type: 'list',
        rows: [
          { title: 'a', end: { rule: 'count', of: { block: 'other' } } },
          { title: 'b', end: 2 },
        ],
      },
      { type: 'list', id: 'other', rows: [{ title: 'x' }, { title: 'y' }, { title: 'z' }] },
    ]),
  );
  assert.deepEqual(chain.faults, []);
  assert.ok(chain.view.blocks[0]?.type === 'stat');
  assert.equal(sayValue(chain.view.blocks[0].value), '5');
  const round = derive(
    viewOf([
      {
        type: 'list',
        rows: [
          { title: 'a', end: { rule: 'sum', of: { block: 'list', field: 'end' } } },
          { title: 'b', end: 2 },
        ],
      },
    ]),
  );
  assert.equal(round.faults[0]?.code, 'going_round');
});

test('view.derive: numbers are read as people write them, and said one way', () => {
  assert.deepEqual(amountOf('1,284.30 EUR'), { n: 1284.3, unit: 'EUR' });
  assert.deepEqual(amountOf('1.284,30 €'), { n: 1284.3, unit: '€' });
  assert.deepEqual(amountOf('−6.2%'), { n: -6.2, unit: '%' });
  assert.deepEqual(amountOf('$12'), { n: 12, unit: '$' });
  assert.equal(amountOf('LW 482'), null);
  assert.equal(sayAmount(10412.6, 'EUR'), '10,412.60 EUR');
  assert.equal(sayAmount(-6.2, '%'), '−6.2%');
  assert.equal(sayAmount(1200, '€'), '€1,200');
  assert.deepEqual([255, 45, 240].map(saySpan), ['4 h 15', '45 min', '4 h']);
});

test('view.compose: a part stands when its choice is the one that it asks for', () => {
  const block = (id: string, is: Scalar): View['blocks'][number] => ({
    type: 'text',
    id,
    text: id,
    when: { field: 'how', is },
  });
  const options = [
    { title: 'Train', id: 'train' },
    { title: 'Car', id: 'car' },
  ];
  const view = {
    ...viewOf([]),
    blocks: [
      { type: 'choice', id: 'how', kind: 'segment', options },
      block('platform', 'train'),
      block('garage', 'car'),
    ],
  } as View;
  const texts = (how: string[]): string[] => cardBlocks(view, { how }).filter((id) => id !== 'how');
  assert.deepEqual(texts(['train']), ['platform']);
  assert.deepEqual(texts(['car']), ['garage']);
  assert.deepEqual(texts([]), []);
});

test('view.derive: the common ways to write money are read, and what is no one number is told', () => {
  for (const [text, n, unit] of [
    ['EUR 300', 300, 'EUR'],
    ['US$300', 300, 'USD'],
    ['300 US$', 300, 'USD'],
    ['300,- €', 300, '€'],
    ['1.200,– EUR', 1200, 'EUR'],
    ['300.– CHF', 300, 'CHF'],
    ['ca. 300 EUR', 300, 'EUR'],
    ['~300 EUR', 300, 'EUR'],
    ["1'200.50 CHF", 1200.5, 'CHF'],
    ['1’200 CHF', 1200, 'CHF'],
    ['1 200,50 EUR', 1200.5, 'EUR'],
    ['1\u00a0200,50 €', 1200.5, '€'],
    ['300 Eur', 300, 'EUR'],
    ['300 EUR*', 300, 'EUR'],
    ['−€12', -12, '€'],
    ['300 EUR (shop.example)', 300, 'EUR'],
    ['300 EUR [s1]', 300, 'EUR'],
    ['300 EUR (a.example, www.b.example)', 300, 'EUR'],
  ] as const)
    assert.deepEqual(amountOf(text), { n, unit }, text);
  for (const text of ['300 EUR (2.50)', '2 x 30 EUR', '3–5 EUR', '- 12 - EUR 3'])
    assert.equal(amountOf(text), null, text);
  assert.equal(result('sum', cells('300 Eur', '300 EUR*', 'EUR 300', '300,- EUR'), 'n'), 1200);
  assert.equal(faultOf('sum', cells('300 EUR', '2 x 30 EUR'), 'n'), 'unclear_number');
  assert.equal(worked('sum', cells('300 EUR', 'not known'), 'n').missing, 1);
});

test('view.derive: money written the German way is added right, and what has two readings is sent back', () => {
  const sum = worked('sum', cells('1.450 EUR', '612,50 EUR', '1.200,00 EUR'), 'n');
  assert.deepEqual([sum.result, sum.unit, sum.missing], [3262.5, 'EUR', undefined]);
  assert.equal(result('sum', cells('2.350.000 EUR', '€1.450'), 'n'), 2_351_450);
  assert.equal(result('sum', cells('2.350.000', 1), 'n'), 2_350_001);
  assert.equal(result('sum', cells('0,450 kg', '0.250 kg'), 'n'), 0.7);
  assert.equal(result('max', cells('3.125%', '2.75%'), 'n'), '3.125%');
  assert.equal(faultOf('sum', cells('1.450 km', '612 km'), 'n'), 'unclear_number');
  assert.equal(faultOf('sum', cells('1.459 EUR/l'), 'n'), 'unclear_number');
  assert.equal(faultOf('max', cells('1.450', 3), 'n'), 'unclear_number');
});

test('view.derive: a change goes by dates that code can read, or is a fault', () => {
  const months = (...names: string[]): object[] =>
    names.map((month, i) => ({ title: month, cells: { month, n: [300, 200, 100][i] ?? 0 } }));
  assert.equal(result('change', months('December', 'November', 'October'), 'n'), 200);
  assert.equal(faultOf('change', months('December', 'some day', 'October'), 'n'), 'no_dates');
  assert.equal(faultOf('last', months('January', 'December'), 'n'), 'no_dates');
  const dated = months('2026-12', '2026-11', '2026-10');
  assert.equal(result('change', dated, 'n', { as: 'percent' }), 200);
  assert.equal(result('last', dated, 'n'), 300);
  // Rows that stand by the size of the amount say nothing of when.
  assert.equal(faultOf('change', months('January', 'December', 'February'), 'n'), 'no_dates');
  const clock = [
    { at: '18:00', cells: { n: 9 } },
    { at: '9:30', cells: { n: 4 } },
  ];
  for (const day of [clock, clock.toReversed()]) assert.equal(faultOf('change', day, 'n'), 'no_dates');
  // What is drawn along an axis stands in its order.
  const chart = viewOf([
    { type: 'stat', value: { rule: 'change', of: { block: 'chart', field: 'Slept' } } },
    {
      type: 'chart',
      kind: 'bars',
      x: ['Mon', 'Tue'],
      unit: 'h',
      series: [{ name: 'Slept', values: [7, 5] }],
    },
  ]);
  const { view, faults } = derive(chart);
  assert.deepEqual(faults, []);
  assert.ok(view.blocks[0]?.type === 'stat');
  assert.equal(sayValue(view.blocks[0].value), '−2 h');
});

test('view.derive: a number that a block names by its unit alone carries it', () => {
  const table = (cost: unknown[], more: object = {}): View =>
    viewOf([
      { type: 'stat', value: { rule: 'sum', of: { block: 'table', field: 'cost' } } },
      {
        type: 'table',
        columns: [
          { key: 'shop', title: 'Shop' },
          { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR' },
        ],
        rows: cost.map((c, i) => ({ cells: { shop: `S${i}`, ...(c === null ? {} : { cost: c }) } })),
        total: ['cost'],
        ...more,
      },
    ]);
  const { view } = derive(table([375, null, 200]));
  const [stat, foot] = view.blocks;
  assert.ok(stat?.type === 'stat' && foot?.type === 'table');
  assert.equal(sayValue(stat.value), '575 EUR');
  assert.equal(sayMissing(stat.value, view), '1 cost not known');
  assert.deepEqual(foot.foot, [
    { rule: 'sum', of: { block: 'table', field: 'cost' }, result: 575, missing: 1, unit: 'EUR' },
  ]);
  assert.deepEqual(derive(table(['480 USD', '210 EUR'])).faults, [
    { path: 'blocks[0].value.of', code: 'mixed_units' },
    { path: 'blocks[1].foot[0].of', code: 'mixed_units' },
  ]);
  // A bare number beside dollars is of the unit of the column.
  assert.equal(derive(table(['480 USD', 210])).faults.length, 2);
  assert.equal(worked('sum', [{ cells: { n: '' } }, { cells: { n: '' } }], 'n').result, undefined);
});

test('view.derive: what is missing has the name of its column, where it has one', () => {
  const missing = (title: string, more: (number | null)[]): string => {
    const { view } = derive(
      viewOf([
        { type: 'stat', value: { rule: 'mean', of: { block: 'table', field: 'n' } } },
        {
          type: 'table',
          columns: [
            { key: 'shop', title: 'Shop' },
            { key: 'n', title, kind: 'number' },
          ],
          rows: [3, ...more].map((n, i) => ({ cells: { shop: `S${i}`, ...(n === null ? {} : { n }) } })),
        },
      ]),
    );
    const [stat] = view.blocks;
    assert.ok(stat?.type === 'stat');
    return sayMissing(stat.value, view);
  };
  assert.equal(missing('Cost', [2]), '');
  assert.equal(missing('Cost', [null]), '1 cost not known');
  assert.equal(missing('Cost, EUR', [null, null]), 'cost not known for 2');
  assert.equal(missing('VAT (19%)', [null]), '1 VAT not known');
  assert.equal(missing('Price a Night', [null]), '1 price a night not known');
  assert.equal(missing('', [null]), '1 not known');
  const list = derive(
    viewOf([
      { type: 'stat', value: { rule: 'sum', of: { block: 'list', field: 'end' } } },
      { type: 'list', rows: [{ title: 'Rent', end: 900 }, { title: 'Power' }] },
    ]),
  ).view;
  const [stat] = list.blocks;
  assert.ok(stat?.type === 'stat');
  assert.equal(sayMissing(stat.value, list), '1 not known');
});

test('view.derive: of two values the one that lacks something gives its name', () => {
  const said = (a: unknown, b: unknown): string => {
    const { view, faults } = derive(
      viewOf([
        { type: 'stat', id: 'left', value: { rule: 'left', a, b } },
        { type: 'stat', id: 'spent', value: sum('cost') },
        { type: 'stat', id: 'paid', value: sum('paid') },
        { type: 'slider', id: 'plan', label: 'Plan', min: 0, max: 900, value: 600 },
        { type: 'picker', id: 'who', kind: 'who', label: 'Who' },
        {
          type: 'table',
          columns: [
            { key: 'shop', title: 'Shop' },
            { key: 'cost', title: 'Cost', kind: 'number' },
            { key: 'paid', title: 'Paid', kind: 'number' },
          ],
          rows: [{ cells: { shop: 'A', cost: 3, paid: 3 } }, { cells: { shop: 'B', paid: 1 } }],
        },
      ]),
    );
    assert.deepEqual(faults, []);
    const [stat] = view.blocks;
    assert.ok(stat?.type === 'stat');
    return sayMissing(stat.value, view);
  };
  const sum = (field: string): object => ({ rule: 'sum', of: { block: 'table', field } });
  for (const all of [2040, '2040', 'plan', 'paid']) {
    assert.equal(said(all, sum('cost')), '1 cost not known');
    assert.equal(said(all, 'spent'), '1 cost not known');
  }
  assert.equal(said('spent', sum('cost')), 'cost not known for 2');
  // Which of the two it is cannot be told, so nothing is said of it.
  assert.equal(said(sum('paid'), sum('cost')), '1 not known');
  assert.equal(said('who', 'spent'), '2 not known');
});

test('view.derive: left, per and until are worked out of two values', () => {
  const view = viewOf([
    { type: 'stat', id: 'goal', label: 'The goal', value: 4000, unit: 'EUR' },
    { type: 'slider', id: 'extra', label: 'A month', min: 0, max: 500, value: 200, unit: 'EUR a month' },
    {
      type: 'stat',
      id: 'open',
      value: { rule: 'left', a: 'goal', b: { rule: 'sum', of: { block: 'saved' } } },
    },
    { type: 'stat', id: 'months', value: { rule: 'per', a: 'open', b: 'extra' } },
    {
      ...{ type: 'stat', id: 'night' },
      value: { rule: 'per', a: 'hotel.r1.price', b: { rule: 'nights', of: { block: 'hotel' } } },
    },
    { type: 'stat', id: 'trip', value: { rule: 'until', a: 'hotel.r1.at' } },
    { type: 'stat', id: 'fixed', value: { rule: 'left', a: '1.200 EUR', b: 200 } },
    {
      ...{ type: 'list', id: 'saved', unit: 'EUR' },
      rows: [
        { title: 'January', end: 1500 },
        { title: 'February', end: 500 },
      ],
    },
    {
      ...{ type: 'list', id: 'hotel' },
      rows: [
        { id: 'r1', title: 'Hotel', at: '2027-03-23', until: '2027-03-26', cells: { price: '360 EUR' } },
      ],
    },
  ]);
  const said = (state: object, today: string): Record<string, string> => {
    const out = derive(view, { ...state }, today);
    assert.deepEqual(out.faults, []);
    return Object.fromEntries(
      out.view.blocks.flatMap((b) => (b.type === 'stat' ? [[b.id, sayValue(b.value, b.unit)]] : [])),
    );
  };
  assert.deepEqual(said({}, '2027-03-11'), {
    ...{ goal: '4,000 EUR', open: '2,000 EUR', months: '10 months', night: '120 EUR per night' },
    ...{ trip: '12 days', fixed: '1,000 EUR' },
  });
  // The slider moves the number, and another day the days.
  assert.equal(said({ extra: 400 }, '2027-03-11')['months'], '5 months');
  assert.equal(said({ extra: 0 }, '2027-03-11')['months'], '–');
  assert.deepEqual(
    ['2027-03-22', '2027-03-23', '2027-03-25'].map((day) => said({}, day)['trip']),
    ['1 day', 'today', '2 days ago'],
  );
  // Without a clock what was worked out last still stands.
  const kept = derive(derive(view, {}, '2027-03-11').view).view.blocks[5];
  assert.equal(kept?.type === 'stat' && sayValue(kept.value), '12 days');
});

test('view.derive: a side that is not there, no number or of another unit is a fault', () => {
  const code = (value: object): unknown =>
    derive(
      viewOf([
        { type: 'stat', id: 'x', value },
        { type: 'stat', id: 'miles', value: 40, unit: 'km' },
        { type: 'list', rows: [{ id: 'a', title: 'A', end: '12 EUR', at: 'soon' }] },
      ]),
      {},
      '2027-03-11',
    ).faults.map((f) => [f.path.replace('blocks[0].value.', ''), f.code])[0];
  assert.deepEqual(code({ rule: 'left', a: 'list.a.end' }), ['b', 'no_such_value']);
  assert.deepEqual(code({ rule: 'left', a: 'budget', b: 3 }), ['a', 'no_such_value']);
  assert.deepEqual(code({ rule: 'left', a: 'list.a.end', b: 'miles' }), ['b', 'mixed_units']);
  assert.deepEqual(code({ rule: 'left', a: 'list.a.title', b: 3 }), ['a', 'no_numbers']);
  assert.deepEqual(code({ rule: 'left', a: 'list.a.cost', b: 3 }), ['a', 'no_such_field']);
  assert.deepEqual(code({ rule: 'until', a: 'list.a.at' }), ['a', 'no_dates']);
  // Two steps and no more.
  const deep = { rule: 'left', of: { block: 'list' } };
  assert.deepEqual(code({ rule: 'per', a: deep, b: 3 }), ['a', 'no_such_value']);
});

/** One offer has its fees in the price, and of one nobody knows them. */
const INCLUDED = (more: object = {}, fees: unknown = 'included'): View =>
  viewOf([
    ...[
      { id: 'cheap', value: { rule: 'sum', of: { block: 't', field: 'price' } } },
      { id: 'count', value: { rule: 'count', of: { block: 't' } } },
      { id: 'share', value: { rule: 'share', of: { block: 't', field: 'price' } } },
      { id: 'best', value: { rule: 'min', of: { block: 't', field: 'price' }, show: 'name' } },
    ].map(({ id, value }) => ({
      ...{ type: 'stat', id },
      value: { ...value, where: { field: 'total', atMost: 40 } },
    })),
    { type: 'stat', id: 'fees', value: { rule: 'sum', of: { block: 't', field: 'fees' } } },
    { type: 'stat', id: 'one', value: { rule: 'left', a: 100, b: 't.a.total' } },
    {
      ...{ type: 'table', id: 't', total: ['total'], ...more },
      columns: [
        { key: 'name', title: 'Name' },
        { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
        { key: 'fees', title: 'Fees', kind: 'money', unit: 'EUR' },
        { key: 'total', title: 'Total', kind: 'sum', unit: 'EUR', of: ['price', 'fees'] },
      ],
      rows: [
        { id: 'a', cells: { name: 'a', price: 10, fees } },
        { id: 'b', cells: { name: 'b', price: 40, fees: 5 } },
        { id: 'c', cells: { name: 'c', price: 30, fees: 0 } },
        { id: 'd', cells: { name: 'd', price: 20 } },
      ],
    },
  ]);
const saidOf = (view: View): Record<string, [string, string]> =>
  Object.fromEntries(
    view.blocks.flatMap((b) =>
      b.type === 'stat' ? [[b.id, [sayValue(b.value, b.unit), sayMissing(b.value, view)]]] : [],
    ),
  );

test('view.derive: a word in a cell that a sum needs is said as it stands, and the row is not ranked', () => {
  const lacks = (view: View): string[] => {
    const table = derive(view).view.blocks.find((b) => b.type === 'table');
    assert.ok(table);
    return table.rows.map((r) => sayLack(table, r.cells, 'total'));
  };
  assert.deepEqual(lacks(INCLUDED()), ['fees included', '', '', 'fees not known']);
  const ranked = ['fees included, not ranked', '', '', 'fees not known'];
  assert.deepEqual(lacks(INCLUDED({ sort: 'total' })), ranked);
  assert.deepEqual(lacks(INCLUDED({ sort: '-total' })), ranked);
  // Another order says nothing of the total.
  assert.equal(lacks(INCLUDED({ sort: 'price' }))[0], 'fees included');
  assert.equal(lacks(INCLUDED({}, true))[0], 'fees yes');
  assert.equal(lacks(INCLUDED({}, 'a'.repeat(60)))[0], `fees ${'a'.repeat(40)}…`);
  const { view } = derive(INCLUDED({ sort: 'total' }));
  const table = view.blocks.find((b) => b.type === 'table');
  assert.ok(table);
  assert.deepEqual(
    standing(view, table).map((s) => s.row['id']),
    ['c', 'b', 'a', 'd'],
  );
  assert.equal(table.foot?.[0]?.result, 105);
  assert.equal(sayMissing(table.foot?.[0], view), 'fees not counted for 2');
  assert.match(fallbackOf({ ...view, lead: 't' }), /10 EUR \(fees included, not ranked\)/);
});

test('view.derive: a rule with a filter says how many rows nobody can judge', () => {
  assert.deepEqual(saidOf(derive(INCLUDED()).view), {
    cheap: ['30 EUR', 'fees not counted for 2'],
    count: ['1', 'fees not counted for 2'],
    share: ['30%', 'fees not counted for 2'],
    best: ['c', 'fees not counted for 2'],
    fees: ['5 EUR', 'fees not counted for 2'],
    one: ['90 EUR', '1 not counted'],
  });
  const empty = saidOf(derive(INCLUDED({}, null)).view);
  assert.deepEqual(
    [empty['cheap'], empty['one']],
    [
      ['30 EUR', 'total not known for 2'],
      ['90 EUR', '1 not known'],
    ],
  );
  // A row that something else keeps out is not open, and a filter without ends judges every row.
  const where = (more: object): (number | undefined)[] => {
    const rows = [{ cells: { n: 1, kind: 'x' } }, { cells: { kind: 'x' } }, { cells: { kind: 'y' } }];
    const { missing } = worked('count', rows, undefined, { where: { field: 'n', ...more } });
    return [missing];
  };
  assert.deepEqual(where({ atLeast: 1 }), [2]);
  assert.deepEqual(where({ atLeast: 1, set: true }), [undefined]);
  assert.deepEqual(where({ set: true }), [undefined]);
});

test('view.derive: left and per count no total row', () => {
  const bill = [
    { title: 'Hotel', end: 900 },
    { title: 'Ferry', end: 100 },
    { title: 'Total', end: 1000, isTotal: true },
  ];
  const { view, faults } = derive(
    viewOf([
      ...['list', 'table'].flatMap((block) => {
        const [sum, count] = ['sum', 'count'].map((rule) => ({
          rule,
          of: { block, ...(rule === 'sum' ? { field: 'end' } : {}) },
        }));
        return [
          { type: 'stat', id: `left_${block}`, value: { rule: 'left', a: '15000 EUR', b: sum } },
          { type: 'stat', id: `per_${block}`, value: { rule: 'per', a: sum, b: count } },
        ];
      }),
      { type: 'list', unit: 'EUR', rows: bill },
      {
        type: 'table',
        columns: [
          { key: 'title', title: 'What' },
          { key: 'end', title: 'Cost', kind: 'money', unit: 'EUR' },
        ],
        rows: bill.map(({ title, end, isTotal }) => ({
          cells: { title, end },
          ...(isTotal === true ? { isTotal } : {}),
        })),
      },
    ]),
  );
  assert.deepEqual(faults, []);
  assert.deepEqual(saidOf(view), {
    left_list: ['14,000 EUR', ''],
    per_list: ['500 EUR', ''],
    left_table: ['14,000 EUR', ''],
    per_table: ['500 EUR', ''],
  });
});

test('view.cut: a table says which rows its filter leaves out though they may fit', () => {
  const shown = (more: object, fees: unknown = 'included', state: object = {}): string => {
    const { view } = derive(INCLUDED(more, fees));
    const table = view.blocks.find((b) => b.type === 'table');
    assert.ok(table);
    return sayUnshown(view, table, { ...state });
  };
  const where = { field: 'total', atMost: 60 };
  assert.equal(shown({}), '');
  // One has a word in place of its fees, and of one nobody knows them.
  assert.equal(shown({ where }), '2 not shown: fees not counted');
  assert.equal(shown({ where }, 5), '1 not shown: total not known');
  assert.equal(shown({}, 5, { 't:where': where }), '1 not shown: total not known');
  // What another part of the filter keeps out is not left open.
  assert.equal(shown({ where }, 5, { 't:where': { field: 'name', is: 'a' } }), '');
  const list = viewOf([
    { type: 'list', where: { field: 'end', atMost: 5 }, rows: [{ title: 'a' }, { title: 'b', end: 9 }] },
  ]);
  const [rows] = list.blocks;
  assert.ok(rows);
  assert.equal(sayUnshown(list, rows), '1 not shown: not known whether it fits');
  const { view } = derive(INCLUDED({ where }, null));
  assert.match(fallbackOf({ ...view, lead: 't' }), /^2 not shown: total not known$/m);
});

const figure = (view: View, id: string): string => {
  const b = view.blocks.find((x) => x.id === id);
  assert.ok(b?.type === 'stat');
  return sayValue(b.value, b.unit);
};

test('view.derive: a week has its seven days beside a figure and inside one, with an event or without', () => {
  const days = { rule: 'days', of: { block: 'week' } };
  for (const events of [[{ at: '2027-03-02T09:00', until: '2027-03-02T10:00', title: 'Visit' }], []]) {
    const { view, faults } = derive(
      viewOf([
        { type: 'stat', id: 'days', value: days },
        { type: 'stat', id: 'each', value: { rule: 'per', a: '700 EUR', b: days } },
        { type: 'stat', id: 'nights', value: { rule: 'per', a: '600 EUR', b: { ...days, rule: 'nights' } } },
        { type: 'calendar', id: 'week', kind: 'week', from: '2027-03-01', to: '2027-03-07', events },
      ]),
    );
    assert.deepEqual(faults, []);
    assert.deepEqual(
      ['days', 'each', 'nights'].map((id) => figure(view, id)),
      ['7', '100 EUR per day', '100 EUR per night'],
    );
  }
});

test('view.derive: a filter over a week asks for its events, beside a figure and inside one', () => {
  const days = { rule: 'days', of: { block: 'week' }, where: { field: 'title', is: 'Visit' } };
  const { view } = derive(
    viewOf([
      { type: 'stat', id: 'days', value: days },
      { type: 'stat', id: 'each', value: { rule: 'per', a: '700 EUR', b: days } },
      {
        ...{ type: 'calendar', id: 'week', kind: 'week', from: '2027-03-01', to: '2027-03-07' },
        events: [
          { at: '2027-03-02T09:00', title: 'Visit' },
          { at: '2027-03-04T09:00', title: 'Visit' },
          { at: '2027-03-05T09:00', title: 'Call' },
        ],
      },
    ]),
  );
  assert.deepEqual([figure(view, 'days'), figure(view, 'each')], ['2', '350 EUR per day']);
});

test('view.derive: a figure is in the currency of the rows that stand, whatever stood there before', () => {
  const sum = { rule: 'sum', of: { block: 'offers' } };
  let view = viewOf([
    { type: 'stat', id: 'sum', value: sum },
    { type: 'stat', id: 'least', value: { rule: 'min', of: { block: 'offers', field: 'end' } } },
    { type: 'stat', id: 'left', value: { rule: 'left', a: sum, b: 5 } },
    { type: 'stat', id: 'night', value: { rule: 'per', a: sum, b: '5 nights' } },
    { type: 'stat', id: 'called', value: { ...sum, unit: 'points' } },
    { type: 'choice', id: 'region', options: [{ title: 'EU' }, { title: 'US' }], value: ['EU'] },
    {
      ...{ type: 'list', id: 'offers', unit: 'EUR', where: { field: 'region', control: 'region' } },
      rows: [
        { title: 'a', end: 10, cells: { region: 'EU' } },
        { title: 'b', end: '25 USD', cells: { region: 'US' } },
      ],
    },
  ]);
  const europe = ['10 EUR', '10 EUR', '5 EUR', '2 EUR per night', '10 points'];
  const states = ['25 USD', '25 USD', '20 USD', '5 USD per night', '25 points'];
  for (const [region, said] of [
    ['EU', europe],
    ['US', states],
    ['EU', europe],
  ] as const) {
    // As a device does: from what was worked out before.
    view = derive(view, { region: [region] }).view;
    assert.deepEqual(
      ['sum', 'least', 'left', 'night', 'called'].map((id) => figure(view, id)),
      said,
    );
  }
});

test('view.derive: no foot adds up rows that a finger has hidden', () => {
  const view = viewOf([
    {
      ...{ type: 'table', id: 't', total: ['cost'] },
      columns: [
        { key: 'name', title: 'Name' },
        { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR' },
      ],
      rows: [{ cells: { name: 'a', cost: 30 } }, { cells: { name: 'b', cost: 60 } }],
    },
  ]);
  const foot = (from: View, state = {}): unknown => {
    const [t] = derive(from, state).view.blocks;
    return t?.type === 'table' ? t.foot?.map((f) => f.result) : 'no table';
  };
  const { view: sent } = derive(view);
  assert.deepEqual(foot(sent), [90]);
  assert.equal(foot(sent, { 't:where': { field: 'cost', atMost: 40 } }), undefined);
  assert.deepEqual(foot(sent, { 't:sort': '-cost' }), [90]);
});

test('view.derive: the last dot goes with its event, and one that the bot set stays', () => {
  const month = { type: 'calendar', kind: 'month', from: '2027-03-01', to: '2027-03-31' };
  const later = { title: 'Visit', at: '2027-04-01T10:00' };
  const { view } = derive(
    viewOf([
      { ...month, id: 'rows', rows: 'visits', marks: ['2027-03-17'] },
      { ...month, id: 'events', events: [later], marks: ['2027-03-17'] },
      { ...month, id: 'own', marks: ['2027-03-17'] },
      { type: 'list', id: 'visits', rows: [later] },
    ]),
  );
  assert.deepEqual(
    view.blocks.map((b) => (b.type === 'calendar' ? b.marks : undefined)),
    [undefined, undefined, ['2027-03-17'], undefined],
  );
});
