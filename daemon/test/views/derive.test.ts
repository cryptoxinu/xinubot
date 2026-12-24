import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Rule, Scalar, View, Worked } from '@xinu/proto';
import { cardBlocks } from '../../src/views/cut.ts';
import { derive, sayValue } from '../../src/views/derive.ts';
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

test('view.derive: the drawn views come out as they are stored', () => {
  assert.equal(fixtures.length, 16);
  for (const { file, view } of fixtures) {
    const again = derive(bareView(view));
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
  assert.equal(result('last', cells(4, -1, 9), 'n'), 9);
  assert.equal(result('change', cells(200, 150, 230), 'n'), 30);
  assert.equal(result('change', cells(200, 150, 230), 'n', { as: 'percent' }), 15);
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
  assert.equal(worked('sum', cells(1, '42,000 pts + 96'), 'n').missing, 1);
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
  assert.equal(result('change', cells(0, 5), 'n', { as: 'percent' }), undefined);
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
        { cells: { name: 'c' } },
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
      { name: 'c' },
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
