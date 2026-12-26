import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Block, Json } from '@xinu/proto';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { derive } from '../../src/views/derive.ts';
import { context, viewOf } from './support.ts';

const check = (blocks: object[], last = false): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(viewOf(blocks))) as Json, context({ last }));
const faults = (c: ViewCheck): [string, string][] => c.faults.map((f) => [f.path, f.code]);

describe('view.figures: a column that adds others', () => {
  /** A stay with a price and a fee, and the column that adds the two. */
  const stay = (price: object, fee: object, cells: object, more: object = {}): object => ({
    ...{ type: 'table', id: 'stays' },
    columns: [
      { key: 'name', title: 'Name' },
      { key: 'price', title: 'Price', ...price },
      { key: 'fee', title: 'Fee', ...fee },
      { key: 'all', title: 'Together', kind: 'sum', of: ['price', 'fee'], ...more },
    ],
    rows: [{ cells: { name: 'Inn', ...cells } }, { cells: { name: 'Mill', price: 80, fee: 10 } }],
  });
  const eur = { kind: 'money', unit: 'EUR' };
  const usd = { kind: 'money', unit: 'USD' };
  const bare = { price: 100, fee: 20 };
  const mixed = [['blocks.stays.columns[3]', 'mixed_units']];
  const tableIn = ({ view }: ViewCheck): Extract<Block, { type: 'table' }> => {
    const [table] = view?.blocks ?? [];
    return table?.type === 'table' ? table : assert.fail('no table');
  };

  it('never adds two currencies, whether the column or the cell names them', () => {
    const found = check([stay(eur, usd, bare)]);
    assert.deepEqual(faults(found), mixed);
    assert.match(found.faults[0]?.says ?? '', /it adds up EUR and USD/);
    assert.deepEqual(faults(check([stay(eur, {}, { price: 100, fee: '20 USD' })])), mixed);
    assert.deepEqual(faults(check([stay({}, {}, { price: '€100', fee: '$20' })])), mixed);
  });

  it('never adds two kinds of dollars through a "$" that may be either, in whatever order', () => {
    const cad = { kind: 'money', unit: 'CAD' };
    const sign = { price: '$100', fee: 20 };
    assert.deepEqual(faults(check([stay(usd, cad, sign)])), mixed);
    assert.deepEqual(faults(check([stay(cad, usd, sign)])), mixed);
    assert.deepEqual(faults(check([stay(usd, cad, { price: '$100', fee: '$20' })])), mixed);
    // Without a column that names one, each is held against each.
    const table = stay({}, {}, {});
    const cells = [
      { name: 'Inn', price: '$100', fee: '20 USD' },
      { name: 'Mill', price: '80 USD', fee: '10 CAD' },
    ];
    for (const list of [cells, cells.toReversed()])
      assert.deepEqual(faults(check([{ ...table, rows: list.map((c) => ({ cells: c })) }])), mixed);
    const last = tableIn(check([stay(usd, cad, { ...sign, all: 120 })], true));
    assert.deepEqual(
      last.columns.map((c) => c.key),
      ['name', 'price', 'fee'],
    );
    assert.deepEqual(faults(check([stay(usd, usd, sign)])), []);
  });

  it('nor two that a column before it has added, nor calls the sum by another', () => {
    const table = stay(eur, eur, bare) as { columns: object[]; rows: { cells: object }[] };
    const columns = [
      ...table.columns,
      { key: 'tax', title: 'Tax', ...usd },
      { key: 'full', title: 'In full', kind: 'sum', of: ['all', 'tax'] },
    ];
    const rows = table.rows.map(({ cells }) => ({ cells: { ...cells, tax: 3 } }));
    assert.deepEqual(faults(check([{ ...table, columns, rows }])), [
      ['blocks.stays.columns[5]', 'mixed_units'],
    ]);
    assert.deepEqual(faults(check([stay(eur, eur, bare, { unit: 'USD' })])), [
      ['blocks.stays.columns[3].unit', 'other_unit'],
    ]);
  });

  it('is left out where it comes a second time, with the number that the bot gave', () => {
    const table = tableIn(check([stay(eur, usd, { ...bare, all: 120 })], true));
    assert.deepEqual(
      table.columns.map((c) => c.key),
      ['name', 'price', 'fee'],
    );
  });

  it('adds what is in one unit, however it is written', () => {
    for (const [price, fee, cells, more] of [
      [eur, eur, bare, {}],
      [eur, {}, bare, { unit: 'EUR' }],
      [eur, {}, { price: '€100', fee: '20 EUR' }, { unit: 'EUR in all' }],
      [usd, {}, { price: 100, fee: '$20' }, {}],
      [{}, {}, { price: '1 night', fee: '119 nights' }, {}],
    ] as const) {
      const found = check([stay(price, fee, cells, more)]);
      assert.deepEqual(faults(found), [], JSON.stringify([price, fee, cells]));
      assert.equal(tableIn(found).rows[0]?.cells['all'], 120);
    }
  });
});

describe('view.figures: a figure that filters by the id of a row', () => {
  it('is kept as it is worked out anew, also where two rows had that id', () => {
    const january = (cost: number): object => ({ id: 'jan', cells: { what: 'January', cost } });
    const { view, faults: found } = check([
      {
        ...{ type: 'table', id: 'water', title: 'Water' },
        columns: [
          { key: 'what', title: 'Month' },
          { key: 'cost', title: 'Cost', unit: 'EUR' },
        ],
        rows: [january(30), january(31)],
      },
      {
        ...{ type: 'stat', id: 'one', label: 'Water in January' },
        value: { rule: 'sum', of: 'water.cost', where: { field: 'id', is: 'jan' } },
      },
    ]);
    assert.deepEqual(found, []);
    assert.ok(view);
    const kept = view.blocks.find((b) => b.id === 'one');
    assert.ok(kept?.type === 'stat' && typeof kept.value === 'object');
    assert.equal(kept.value.result, 30);
    assert.deepEqual(derive(view, {}, '2027-03-11').view, view);
  });
});
