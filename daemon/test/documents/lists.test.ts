import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CellValue, SheetQuery } from '../../src/documents/types.ts';
import { type Content, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, csv, tablesIn } from './support/books.ts';
import { Draw } from './support/random-tables.ts';

/** The second round of the last look of the audit: names written once, subtotals in lists, and small rounded figures. */

const plain = (v: CellValue): string | null =>
  v === null || typeof v === 'string' ? v : typeof v === 'object' ? Object.values(v).join('') : String(v);
interface Said {
  rows: (string | null)[][];
  /** The first figure of the first row. */
  sum: string | null;
  exact: boolean;
  notes: string;
}
async function sums(bytes: Buffer, more: Partial<SheetQuery> = {}, of = 'Amount'): Promise<Said> {
  const [t] = await tablesIn(bytes);
  const r = await ask(bytes, {
    ...{ table: t?.id ?? '', measures: [{ fn: 'sum', column: of, as: 's' }] },
    ...more,
  });
  const rows = r.rows.map((row) => row.map(plain));
  return { rows, sum: rows[0]?.at(-1) ?? null, exact: r.exact, notes: r.notes.join('\n') };
}
const isIn = (field: string, value: string | number, op: 'eq' | 'gte' = 'eq'): Partial<SheetQuery> => ({
  where: [{ field, op, value }],
});
type Row = [string | null, number];
const list = (rows: readonly Row[], name = 'Item'): Buffer =>
  oneSheet([[name, 'Amount'], ...rows.map((r) => [...r])]);
/** The figure with the true one beside it, and a doubt. */
const isDoubted = (r: Said, truth: string, name: string): void => {
  assert.equal(r.exact, false, `${name}: ${r.sum}, ${r.notes}`);
  assert.ok([r.sum, r.notes].join(' ').includes(truth), `${name}: no ${truth} in ${r.sum}, ${r.notes}`);
};

test('lists.once: a year, a number of an order or a code that is written once names the rows below it', async () => {
  const table = (names: readonly Content[], blank: Content = null): Content[][] => [
    ['Name', 'Quarter', 'Amount'],
    ...[
      [names[0] ?? null, 'Q1', 1],
      [blank, 'Q2', 20],
    ],
    ...[
      [names[1] ?? null, 'Q1', 300],
      [blank, 'Q2', 4000],
    ],
    ...(names.length < 3 ? [] : [[names[2] ?? null, 'Q1', 50_000]]),
  ];
  const text = (rows: Content[][]): Buffer =>
    csv(rows.map((r) => r.map((c) => (typeof c === 'object' ? '' : String(c))).join(',')).join('\n'));
  const day = (v: number): Content => ({ v, z: 'yyyy-mm-dd' });
  const cases: [string, Buffer, string | number][] = [
    ['years in a CSV', text(table([2023, 2024])), 2024],
    ['orders in a CSV', text(table([48_113, 48_207])), 48_207],
    ['codes in a CSV', text(table(['0471', '0472'])), '0472'],
    ['years as texts', oneSheet(table(['2023', '2024'])), '2024'],
    ['codes as texts', oneSheet(table(['0471', '0472'])), '0472'],
    ['years as numbers', oneSheet(table([2023, 2024])), 2024],
    ['orders as numbers', oneSheet(table([48_113, 48_207])), 48_207],
    ['one code among names', oneSheet(table(['North', '4711', 'West'])), '4711'],
    ['days', oneSheet(table([day(45_300), day(45_400)])), '2024-04-18'],
    ['sections', oneSheet(table(['1.1', '1.2'])), '1.2'],
  ];
  for (const [name, bytes, value] of cases) {
    const [t] = await tablesIn(bytes);
    const one = await sums(bytes, isIn('Name', value));
    assert.deepEqual([one.sum, one.exact], ['4300', false], `${name}: ${one.notes}`);
    assert.match(one.notes, /empty cells? of "Name" (?:was|were) read as the name above.*"s" is 300/, name);
    const each = await sums(bytes, { groupBy: ['Name'] });
    assert.deepEqual(
      [each.rows.map((r) => r[1]).slice(0, 2), each.exact],
      [['21', '4300'], false],
      `${name}, grouped in ${t?.id}: ${each.notes}`,
    );
  }
  // From a year on, or from a day on, is a question about the same names.
  const from = await sums(oneSheet(table([2023, 2024])), isIn('Name', 2024, 'gte'));
  assert.deepEqual([from.sum, from.exact], ['4300', false], from.notes);
});

test('lists.once: an empty cell in a column of amounts is empty', async () => {
  const bytes = oneSheet([
    ['Item', 'Paid', 'Pieces', 'Amount'],
    ['a', '1,250.00 EUR', 7, 1],
    ['b', null, null, 20],
    ['c', '980.50 EUR', 9, 300],
    ['d', null, null, 4000],
  ]);
  const more = await sums(bytes, isIn('Pieces', 8, 'gte'));
  assert.deepEqual([more.sum, more.exact], ['300', true], more.notes);
  const paid = await sums(bytes, { groupBy: ['Paid'] });
  assert.deepEqual([paid.rows.length, paid.exact], [3, true], paid.notes);
  const summed = await sums(bytes, isIn('Pieces', 9), 'Pieces');
  assert.deepEqual([summed.sum, summed.exact], ['9', true], summed.notes);
});

const HOUSE: Row[] = [
  ['Rent', 1200],
  ['Food', 600],
  ['Groceries', 400],
  ['Restaurants', 200],
  ['Phone', 50],
  ['Gym', 40],
  ['Car', 300],
];
const CITIES: Row[] = [
  ['New York', 40],
  ['Europe', 31],
  ['Berlin', 12],
  ['Paris', 9],
  ['Rome', 10],
  ['Tokyo', 8],
  ['Sydney', 5],
];
const named = (rows: readonly Row[], from: string, to: string | null): Row[] =>
  rows.map(([name, v]) => [name === from ? to : name, v]);

test('lists.beside: a row that equals the rows beside it is told with the other figure, and the answer stays exact', async () => {
  const food = await sums(list(HOUSE));
  assert.deepEqual([food.sum, food.exact], ['2790', true], food.notes);
  assert.match(
    food.notes,
    /"Food" \(A3:B3\) equals the 2 rows below it, A4:B4 and A5:B5\. Without it, "s" is 2190\./,
  );
  const europe = await sums(list(CITIES));
  assert.deepEqual([europe.sum, europe.exact], ['115', true]);
  assert.match(
    europe.notes,
    /"Europe" \(A3:B3\) equals the 3 rows below it, A4:B4 to A6:B6\. Without it, "s" is 84\./,
  );
  // Below its parts, beside a name that is set in, and among the rows that a condition kept.
  const below = [...HOUSE.slice(0, 1), ...HOUSE.slice(2, 4), ['Food', 600] as Row, ...HOUSE.slice(4)];
  assert.match((await sums(list(below))).notes, /"Food" \(A5:B5\) equals the 2 rows above it.*"s" is 2190/);
  const inset = await sums(list(named(HOUSE, 'Groceries', '   Groceries')));
  assert.match(inset.notes, /"Food".*"s" is 2190/);
  const year = oneSheet([
    ['Year', 'Item', 'Amount'],
    ...[2023, 2024].flatMap((y) => HOUSE.map(([name, v], i) => [y, name, y === 2024 || i < 3 ? v : v + 7])),
  ]);
  const one = await sums(year, isIn('Year', 2024));
  assert.deepEqual([one.sum, one.exact], ['2790', true], one.notes);
  assert.match(one.notes, /"Food" .*"s" is 2190/);
});

test('lists.beside: the note stays away where it changes nothing', async () => {
  const flat: Row[] = [['Rent', 1310], ...HOUSE.slice(1)];
  const [bytes, fn] = [list(flat), 'max' as const];
  const max = await sums(bytes, { measures: [{ fn, column: 'Amount', as: 's' }] });
  assert.deepEqual([max.sum, max.exact, max.notes], ['1310', true, '']);
  const count = await sums(bytes, { measures: [{ fn: 'count', as: 's' }] });
  assert.match(count.notes, /"Food".*"s" is 6/);
  const kept = await sums(bytes, { totals: 'keep' });
  assert.deepEqual([kept.sum, kept.exact, kept.notes], ['2900', true, '']);
  const apart = await sums(bytes, { groupBy: ['Item'] });
  assert.deepEqual([apart.exact, apart.notes], [true, '']);
  // Many of them say nothing one by one.
  const many = await sums(
    list(Array.from({ length: 60 }, (_, i): Row => [`k${i}`, [30, 10, 20][i % 3] ?? 0])),
  );
  assert.ok(many.notes.split('\n').length <= 3 && many.notes.length < 1000, many.notes);
});

test('lists.wide: a subtotal over some neighbours with the name of a whole, or none, is a doubt', async () => {
  for (const name of ['World', 'Overall', 'Company', 'All regions', null]) {
    isDoubted(await sums(list(named(HOUSE, 'Food', name))), '2190', `${name} at home`);
    isDoubted(await sums(list(named(CITIES, 'Europe', name))), '84', `${name} of cities`);
  }
  // Names that all begin so are those of things.
  const firms = named(named(named(HOUSE, 'Food', 'Company A'), 'Rent', 'Company B'), 'Phone', 'Company C');
  const all = firms.map(([n, v]): Row => [n?.startsWith('Company') === true ? n : `Company ${n}`, v]);
  assert.equal((await sums(list(all))).exact, true);
});

const PARTS: Row[] = [
  ['Asia', 12],
  ['Europe', 13],
  ['Americas', 12],
  ['Africa', 7],
];
test('lists.rounded: small figures that were rounded one by one are not added to their total and called exact', async () => {
  for (const name of ['World', 'Zorvex', 'All regions', null])
    for (const rows of [
      [[name, 45] as Row, ...PARTS],
      [...PARTS, [name, 45] as Row],
    ])
      isDoubted(await sums(list(rows, 'Region')), '44', String(name));
  const tenths: Row[] = [
    ['North', 1.7],
    ['South', 1.2],
    ['East', 1.5],
    ['West', 0.9],
  ];
  isDoubted(await sums(list([['World', 5.4], ...tenths])), '5.3', 'one decimal place');
  isDoubted(await sums(list([['Zorvex', 5.4], ...tenths])), '5.3', 'one decimal place, any name');
  // In each of some years, where the question adds them all up.
  const years = oneSheet([
    ['Year', 'Region', 'Amount'],
    ...[0, 1, 2].flatMap((k) => [
      [2021 + k, 'Zorvex', 45 + 4 * k],
      ...PARTS.map(([region, v]) => [2021 + k, region, v + k]),
    ]),
  ]);
  isDoubted(await sums(years), '144', 'three years');
  isDoubted(await sums(years, { groupBy: ['Year'] }), '44', 'by year');
});

test('lists.wide: World beside countries and regions that overlap is told, though it is the sum of no rows', async () => {
  const rows: Content[][] = [2019, 2020].flatMap((year) =>
    [
      ['Aland', 811],
      ['East and South', 5310],
      ['Borduria', 2_207],
      ['South', 3_102],
      ['Syldavia', 1_999],
      ['World', 7_821],
      ['Zubrowka', 1_404],
    ].map(([name, v]) => [name ?? '', year, Number(v) + (year - 2019) * 17]),
  );
  const bytes = oneSheet([['Country', 'Year', 'Amount'], ...rows]);
  const r = await sums(bytes, isIn('Year', 2020));
  assert.deepEqual([r.sum, r.exact], ['22773', true], r.notes);
  assert.match(r.notes, /"World" \(A14:C14\) was counted like the others.*Without it, "s" is 14935\./);
  const only = await sums(bytes, isIn('Country', 'World'));
  assert.deepEqual([only.exact, only.notes], [true, '']);
});

/** `RANDOM_TABLES=3000 RANDOM_FROM=5000 node --test …` */
const COUNT = Number(process.env['RANDOM_TABLES'] ?? 400);
const FROM = Number(process.env['RANDOM_FROM'] ?? 0);
const LOOKS: ((d: Draw) => number)[] = [
  (d) => d.between(1, 60),
  (d) => d.between(1, 40) * 10,
  (d) => d.between(1, 60) * 1000,
  (d) => d.between(1, 24) * 250_000,
  (d) => d.between(1000, 9999),
];
/** An honest list. Most have small or round numbers, in which sums meet by chance most often. */
function honest(d: Draw): Row[] {
  const look = d.one(LOOKS);
  return Array.from({ length: d.between(6, 12) }, (_, i) => [`k${i}`, look(d)]);
}
const total = (rows: readonly Row[]): number => rows.reduce((n, [, v]) => n + v, 0);

test('lists.random: no subtotal over some neighbours goes unsaid, and one with a wide name is never exact', async () => {
  const wrong: string[] = [];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = new Draw(seed);
    const rows = honest(d);
    const from = d.between(0, rows.length - 3);
    const to = d.between(from + 2, Math.min(rows.length, from + 4));
    const name = d.one(['World', 'Overall', null, 'Food', 'Europe']);
    const all = rows.toSpliced(d.is(0.5) ? from : to, 0, [name, total(rows.slice(from, to))]);
    const r = await sums(list(all));
    const isWide = name !== 'Food' && name !== 'Europe';
    const isTold = [r.sum, r.notes].join(' ').includes(String(total(rows)));
    // Another row that fits by chance can be taken for the total, but never as exact.
    if (isWide ? r.exact || !isTold : r.exact && !isTold)
      wrong.push(`${seed} ${name}: ${r.sum}, not ${total(rows)}. ${r.notes}`);
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} of ${COUNT}`);
});

test('lists.random: two subtotals are told one by one and together', async () => {
  let together = 0;
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const rows = honest(new Draw(seed));
    const [first, second] = [rows.slice(0, 2), rows.slice(3, 5)];
    const r = await sums(
      list([
        ['Food', total(first)],
        ...first,
        ...rows.slice(2, 3),
        ['Travel', total(second)],
        ...rows.slice(3),
      ]),
    );
    const lines = r.notes.split('\n').filter((l) => l.includes(' equals the '));
    // Where a third row fits by chance, or one of them reaches over the other, no figure is that of both.
    if (!r.exact || lines.length !== 2 || !lines[0]?.startsWith('"Food"')) continue;
    if (!lines[1]?.startsWith('"Travel"') || !r.notes.includes('Without both')) continue;
    together++;
    assert.ok(r.notes.includes(`Without both, "s" is ${total(rows)}.`), `${seed}: ${r.notes}`);
  }
  assert.ok(together > 0.1 * COUNT, `${together} of ${COUNT}`);
});

test('lists.random: totals of 4 to 8 small figures, each rounded alone, are never doubled and exact', async () => {
  const wrong: string[] = [];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const d = new Draw(seed);
    const by = d.one([1, 10]);
    const own = Array.from({ length: d.between(4, 8) }, () => d.between(10, 200) / 10 / by);
    const said = (v: number): number => Math.round(v * by) / by;
    const rows = own.map((v, i): Row => [`k${i}`, said(v)]);
    const row: Row = [d.one(['World', 'Zorvex', null]), said(own.reduce((a, b) => a + b, 0))];
    const r = await sums(list(d.is(0.5) ? [row, ...rows] : [...rows, row]));
    const truth = Number(total(rows).toFixed(1));
    if (r.exact && Number(r.sum) !== truth) wrong.push(`${seed} ${JSON.stringify([row, ...rows])}: ${r.sum}`);
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} of ${COUNT}`);
});

test('lists.random: of honest lists fewer than 4 in 100 are doubted', async () => {
  const [doubted, noted]: [string[], number[]] = [[], []];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const rows = honest(new Draw(seed));
    const r = await sums(list(rows));
    if (!r.exact) doubted.push(`${seed} ${JSON.stringify(rows)}: ${r.notes}`);
    else if (r.notes !== '') noted.push(seed);
    if (r.exact) assert.equal(r.sum, String(total(rows)));
  }
  assert.ok(
    doubted.length < 0.04 * COUNT,
    `${doubted.length} of ${COUNT}:\n${doubted.slice(0, 5).join('\n')}`,
  );
  assert.ok(noted.length < 0.3 * COUNT, `${noted.length} of ${COUNT} with a note`);
});
