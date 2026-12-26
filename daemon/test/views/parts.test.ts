import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, TableBlock, View } from '@xinu/proto';
import { derive, sayLack } from '../../src/views/derive.ts';
import { Lacks } from '../../src/views/rows.ts';
import { EACH_OTHER, TWELVE_TIMES, allBefore, viewOf } from './support.ts';

const tableOf = (view: View): TableBlock => {
  const table = view.blocks.find((b: Block) => b.type === 'table');
  assert.ok(table);
  return table;
};
/** What the check of one row may take: each column once, each name in an `of` once, and one question for each sum. */
const most = (t: TableBlock): number =>
  t.columns.length + t.columns.reduce((n, c) => n + (c.of?.length ?? 0) + 1, 0);

/** The time of the processor, so that a busy machine changes nothing; the least of three. */
const least = (work: () => unknown): number =>
  Math.min(
    ...[0, 1, 2].map(() => {
      const began = process.cpuUsage();
      work();
      const used = process.cpuUsage(began);
      return (used.user + used.system) / 1000;
    }),
  );

for (const [name, view] of [
  ['of one column twelve times', TWELVE_TIMES],
  ['of all sums before it', allBefore(200)],
  ['that name each other', EACH_OTHER],
] as const)
  test(`view.parts: sums ${name} are worked out once for each row`, () => {
    const table = tableOf(view);
    for (const { cells } of table.rows) {
      const lacks = new Lacks(table).of(cells);
      for (const c of table.columns) lacks.isPart(c.key);
      for (const c of table.columns) lacks.in(c.key);
      assert.ok(lacks.steps <= most(table), `${lacks.steps} steps, ${most(table)} at most`);
    }
    // Far more than it takes on a slow machine, and far less than going through every path.
    const took = least(() => derive(view));
    assert.ok(took < 1500, `${took} ms`);
  });

test('view.parts: a column that a sum names twice is added once', () => {
  const { view, faults } = derive(
    viewOf([
      {
        ...{ type: 'table', id: 't' },
        columns: [
          { key: 'n', title: 'Name' },
          { key: 'price', title: 'Price', kind: 'number' },
          { key: 'fees', title: 'Fees', kind: 'number' },
          { key: 'total', title: 'Total', kind: 'sum', of: ['price', 'fees', 'price', 'fees'] },
        ],
        rows: [{ cells: { n: 'a', price: 10, fees: 2 } }, { cells: { n: 'b', price: 10 } }],
      },
    ]),
  );
  assert.deepEqual(faults, []);
  const table = tableOf(view);
  assert.deepEqual(
    table.rows.map((r) => [r.cells['total'], sayLack(table, r.cells, 'total')]),
    [
      [12, ''],
      [10, 'fees not known'],
    ],
  );
});
