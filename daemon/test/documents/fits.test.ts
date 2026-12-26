import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Fits, type Names } from '../../src/documents/fits.ts';
import { runQuery } from '../../src/documents/query/run.ts';
import type { CellValue, QueryResult, SheetQuery } from '../../src/documents/types.ts';
import { type Content, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, openBook, tablesIn, tagOf } from './support/books.ts';
import { type Shape, type Summed, summedTable } from './support/total-tables.ts';

/** `exact` is a promise: it is said only when no row of the figure can be the sum of others. */

const plain = (v: CellValue): string | null =>
  v === null || typeof v === 'string' ? v : typeof v === 'object' ? Object.values(v).join('') : String(v);
const rowsOf = (r: QueryResult): (string | null)[][] => r.rows.map((row) => row.map(plain));

/** The sum of a table of names and numbers, with what the answer says. */
async function summed(
  head: string[],
  rows: Content[][],
  more: Partial<SheetQuery> = {},
): Promise<{ sum: string | null; exact: boolean; notes: string }> {
  const bytes = oneSheet([head, ...rows]);
  const [t] = await tablesIn(bytes);
  const column = head.at(-1) ?? '';
  const r = await ask(bytes, {
    ...{ table: t?.id ?? '', measures: [{ fn: 'sum', column, as: 's' }] },
    ...more,
  });
  return { sum: rowsOf(r)[0]?.[0] ?? null, exact: r.exact, notes: r.notes.join('\n') };
}
/** Either figure may come first, and the answer has to name both and the row. */
async function doubts(
  name: string | null,
  work: ReturnType<typeof summed>,
  figures: [string, string],
  ref: string,
): Promise<void> {
  const r = await work;
  assert.equal(r.exact, false, `${name}: ${r.sum}`);
  assert.ok(figures.includes(r.sum ?? ''), `${name}: ${r.sum}`);
  for (const f of figures) assert.ok(f === r.sum || r.notes.includes(f), `${name}: no ${f} in ${r.notes}`);
  assert.ok(r.notes.includes(ref), `${name}: no ${ref} in ${r.notes}`);
}

test('fits.rounded: the real survey of New Zealand: All industries is not added to its 16 parts, though it is up to 2 off', async () => {
  const bytes = readFileSync(
    join(import.meta.dirname, '../fixtures/workbooks/real/nz-enterprise-survey-2021.csv'),
  );
  const [t] = await tablesIn(bytes);
  const level = { field: 'Industry_aggregation_NZSIOC', op: 'eq' as const, value: 'Level 1' };
  const q = {
    ...{ table: t?.id ?? '', read: [{ column: 'Value', decimal: '.' as const }] },
    ...{ groupBy: ['Year'], measures: [{ fn: 'sum' as const, column: 'Value', as: 's' }] },
  };
  // The sums of the 16 parts, by another program (Python, `csv`, `decimal`).
  const parts = '757505 732181 728227 692533 646185 606510 591538 573569 541042'.split(' ');
  const byYear = parts.map((s, i) => [String(2021 - i), s]);
  const all = await ask(bytes, { ...q, where: [level] });
  assert.deepEqual([rowsOf(all), all.exact], [byYear, false]);
  assert.match(all.notes.join('\n'), /9 rows look like totals.*"s" is 1515009 for 2021/);
  const one = await ask(bytes, { ...q, where: [level, { field: 'Year', op: 'eq', value: 2021 }] });
  assert.deepEqual([rowsOf(one), one.exact], [[['2021', '757505']], false]);
  // Who names the row, or leaves it out by its name, has settled it.
  const named = { field: 'Industry_name_NZSIOC', value: 'All industries' };
  const total = await ask(bytes, { ...q, where: [level, { ...named, op: 'eq' }] });
  assert.deepEqual([rowsOf(total)[0], total.exact], [['2021', '757504'], true]);
  const without = await ask(bytes, { ...q, where: [level, { ...named, op: 'ne' }] });
  assert.deepEqual([rowsOf(without), without.exact], [byYear, true]);
});

test('fits.rounded: a total that is 1 lower than its parts is told, and so is one that the conditions kept beside them', async () => {
  const head = ['Year', 'Level', 'Industry', 'Variable', 'Value'];
  const parts: [string, number][] = [
    ['Farming', 48_731],
    ['Mining', 104_687],
    ['Making', 317_404],
    ['Building', 244_925],
  ];
  for (const off of [1, 0]) {
    const rows = [2021, 2020].flatMap((year) => {
      const line = (level: string, industry: string, variable: string, value: number): Content[] => [
        ...[year, level, industry, variable, value],
      ];
      return ['Total income', 'Sales'].flatMap((variable, k) => [
        line('Level 1', 'All industries', variable, 715_747 - off - k * 40_000),
        ...parts.map(([industry, v], i) =>
          line('Level 1', industry, variable, v - (i === 0 ? k * 40_000 : 0)),
        ),
        ...parts.map(([industry, v]) => line('Level 2', `${industry} of sheep`, variable, Math.round(v / 3))),
      ]);
    });
    const where = [
      { field: 'Variable', op: 'eq' as const, value: 'Total income' },
      { field: 'Level', op: 'eq' as const, value: 'Level 1' },
      { field: 'Year', op: 'eq' as const, value: 2021 },
    ];
    await doubts(`${off} off`, summed(head, rows, { where }), ['715747', String(1_431_494 - off)], 'A2:E2');
  }
});

test('fits.names: counts of heads and budgets in round steps with a total of any name are never doubled and exact', async () => {
  const names = ['World', 'Overall', 'All', 'All regions', 'Alle', 'Company', 'All teams', 'Zorvex', null];
  const heads = [
    ['North', 12],
    ['South', 19],
  ] as const;
  for (const name of names) {
    const total: Content[] = [name, 31];
    for (const [rows, ref] of [
      [[total, ...heads], 'A2:B2'],
      [[...heads, total], 'A4:B4'],
    ] as const)
      await doubts(
        name,
        summed(
          ['Region', 'Heads'],
          rows.map((r) => [...r]),
        ),
        ['31', '62'],
        ref,
      );
    // A total of all above two regions with their parts, and budgets in steps of 250,000.
    const nested = (step: number): Content[][] => [
      [name, null, 40 * step],
      ['North', name, 19 * step],
      ['North', 'Rent', 7 * step],
      ['North', 'Wages', 12 * step],
      ['South', name, 21 * step],
      ['South', 'Rent', 5 * step],
      ['South', 'Wages', 16 * step],
    ];
    for (const step of [1, 250_000]) {
      const r = await summed(['Region', 'Item', 'Amount'], nested(step));
      assert.equal(r.exact, false, `${name} by ${step}: ${r.sum}`);
      assert.ok(
        [r.sum, r.notes].join().includes(String(40 * step)),
        `${name} by ${step}: ${r.sum} ${r.notes}`,
      );
    }
  }
  // Said to leave totals out: one with such a name is out, and one that nothing calls a total stays open.
  const middle = (name: string): Content[][] => [
    ['North', 12],
    [name, 31],
    ['South', 19],
  ];
  const out = await summed(['Region', 'Heads'], middle('Alle'), { totals: 'leave_out' });
  assert.deepEqual([out.sum, out.exact], ['31', true]);
  await doubts(
    'Zorvex',
    summed(['Region', 'Heads'], middle('Zorvex'), { totals: 'leave_out' }),
    ['31', '62'],
    'A3:B3',
  );
  const kept = await summed(['Region', 'Heads'], middle('Alle'), { totals: 'keep' });
  assert.deepEqual([kept.sum, kept.exact], ['62', true]);
});

test('fits.plain: the parts of a proven total, the numbers of rows and names that others have bring no doubt', async () => {
  const proven = await summed(
    ['Item', 'Amount'],
    [
      ['a', 10],
      ['b', 20],
      ['c', 30],
      ['Total', 60],
    ],
  );
  assert.deepEqual([proven.sum, proven.exact], ['60', true], '30 is a part, as the total shows');
  const numbered = await summed(
    ['Item', 'No'],
    Array.from({ length: 9 }, (_, i) => [`k${i}`, i + 1]),
  );
  assert.deepEqual([numbered.sum, numbered.exact], ['45', true]);
  // A lamp is as much as a chair and a desk in the north, and nothing of the kind elsewhere.
  const lamps = await summed(
    ['Region', 'Item', 'Amount'],
    [
      ['North', 'Chair', 12],
      ['North', 'Desk', 7],
      ['North', 'Lamp', 19],
      ['South', 'Chair', 20],
      ['South', 'Desk', 9],
      ['South', 'Lamp', 3],
      ['West', 'Chair', 31],
      ['West', 'Desk', 14],
      ['West', 'Lamp', 8],
    ],
  );
  assert.deepEqual([lamps.sum, lamps.exact], ['123', true]);
});

test('fits: chance is told apart from a system among many groups, and a name that says a whole counts all the same', () => {
  const count = 600;
  const groups = Int32Array.from({ length: count }, (_, i) => Math.floor(i / 6));
  // Six small numbers in each group. Some are the sum of the others by chance.
  const values = Float64Array.from({ length: count }, (_, i) => 1 + ((i * i * 7 + i * 13) % 11));
  const names = (ids: Int32Array, isName: boolean): Names => ({ ids, isMost: true, isName });
  const own = Int32Array.from({ length: count }, (_, i) => i);
  const fits = (v: Float64Array, wide = -1): number[] => {
    const f = new Fits({
      ...{ columns: [{ values: v, places: 0 }], names: [names(groups, false), names(own, true)] },
      ...{ isWide: (row) => row === wide, parts: new Uint8Array(count) },
    });
    return [...f.in([own]).keys()].sort((a, b) => a - b);
  };
  assert.deepEqual(fits(values), []);
  const total = (v: Float64Array, g: number): Float64Array =>
    v.with(
      g * 6,
      v.subarray(g * 6 + 1, g * 6 + 6).reduce((n, x) => n + x, 0),
    );
  assert.ok(fits(total(values, 7), 42).includes(42), 'one of them is called All');
  let each: Float64Array = values;
  for (let g = 0; g < 100; g++) each = total(each, g);
  const found = fits(each);
  assert.ok(
    Array.from({ length: 100 }, (_, g) => g * 6).every((row) => found.includes(row)),
    `${found.length}`,
  );
});

/** How many tables of each sort, and the first seed: `RANDOM_TABLES=3000 RANDOM_FROM=5000 node --test …`. */
const COUNT = Number(process.env['RANDOM_TABLES'] ?? 1000);
const FROM = Number(process.env['RANDOM_FROM'] ?? 0);
const inOrder = (rows: readonly (string | null)[][]): string =>
  JSON.stringify(rows.map((r) => JSON.stringify(r)).sort());
/** Six places, as the truth is written. */
const cut = (v: string | null): string | null =>
  v !== null && /^-?\d+\.\d{7,}$/.test(v) ? String(Number(Number(v).toFixed(6))) : v;

async function judged(m: Summed): Promise<{ isRight: boolean; isExact: boolean; said: string }> {
  const r = await runQuery(await openBook(m.bytes, m.name), tagOf(m.bytes), m.query);
  const got = rowsOf(r).map((row) => row.map(cut));
  return {
    isRight: inOrder(got) === inOrder(m.truth),
    isExact: r.exact,
    said: `(${m.parts.join(', ')}) ${JSON.stringify(got)}, not ${JSON.stringify(m.truth)}. ${r.notes.join(' ')}`,
  };
}
async function all(
  shape: Shape | undefined,
  sort: (seed: number, j: Awaited<ReturnType<typeof judged>>) => void,
) {
  for (let seed = FROM; seed < FROM + COUNT; seed++) sort(seed, await judged(summedTable(seed, shape)));
}

test('fits.random: of 1,000 tables with totals of any name none is answered wrongly and exact', async () => {
  const wrong: string[] = [];
  await all(undefined, (seed, j) => {
    if (j.isExact && !j.isRight) wrong.push(`${seed} ${j.said}`);
  });
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} of ${COUNT}`);
});

test('fits.random: of 1,000 tables without a total fewer than 3 in 100 are doubted, and none is wrong and exact', async () => {
  const [wrong, doubted]: [string[], string[]] = [[], []];
  await all('none', (seed, j) => {
    if (!j.isExact) doubted.push(`${seed} ${j.said}`);
    else if (!j.isRight) wrong.push(`${seed} ${j.said}`);
  });
  assert.deepEqual(wrong, []);
  assert.ok(
    doubted.length < 0.03 * COUNT,
    `${doubted.length} of ${COUNT}:\n${doubted.slice(0, 20).join('\n')}`,
  );
});
