import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Content, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, csv, describe, refuses, tablesIn } from './support/books.ts';

const sum = (table: string, column: string) => ({
  table,
  measures: [{ fn: 'sum' as const, column, as: 's' }],
});

test('tables.totals: a last sale of 30 after 10 and 20 may be a total, and a sum has to say so', async () => {
  const sales = oneSheet([
    ['Item', 'Sales'],
    ['a', 10],
    ['b', 20],
    ['c', 30],
  ]);
  const [t] = await tablesIn(sales);
  assert.deepEqual([t?.id, t?.totals, t?.totalsRef, t?.rows], ['Data!A1:B4', 'maybe', 'A4:B4', 3]);
  await refuses(ask(sales, sum('Data!A1:B4', 'Sales')), /A4:B4 of Data!A1:B4 looks like a total.*leave_out/);
  const without = await ask(sales, { ...sum('Data!A1:B4', 'Sales'), totals: 'leave_out' });
  assert.deepEqual([without.rows, without.totalsLeftOut], [[[{ n: '30' }]], ['A4:B4']]);
  const kept = await ask(sales, { ...sum('Data!A1:B4', 'Sales'), totals: 'keep' });
  assert.deepEqual([kept.rows, kept.totalsLeftOut], [[[{ n: '60' }]], []]);
  const listed = await ask(sales, { table: 'Data!A1:B4' });
  assert.equal(listed.total, 3);
  assert.match(listed.notes.join(), /looks like a total/);
});

test('tables.totals: a marked total is left out and named; a word and a subtotal are found', async () => {
  const rows: Content[][] = [
    ['Item', 'Sales'],
    ['a', 10],
    ['b', 25],
    ['Total', { f: 'SUBTOTAL(109,T[Sales])', v: 35 }],
  ];
  const marked = oneSheet(rows, { tables: [{ name: 'T', ref: 'A1:B4', totals: 1 }] });
  const [t] = await tablesIn(marked);
  assert.deepEqual([t?.id, t?.kind, t?.totals, t?.totalsRef, t?.rows], ['T', 'named', 'marked', 'A4:B4', 2]);
  const r = await ask(marked, sum('T', 'Sales'));
  assert.deepEqual([r.rows, r.totalsLeftOut, r.exact], [[[{ n: '35' }]], ['A4:B4'], true]);

  const parts = csv(
    'Region;Betrag\nNord;1,50\nSüd;2,25\nZwischensumme;3,75\nOst;4,00\nWest;1,00\nZwischensumme;5,00\nGesamt;8,75\n',
  );
  const [p] = await tablesIn(parts);
  assert.equal(p?.totalsRef, 'A4:B4,A7:B7,A8:B8');
  const all = await ask(parts, { ...sum(p?.id ?? '', 'Betrag'), totals: 'leave_out' });
  assert.deepEqual(all.rows, [[{ n: '8.75' }]]);

  // A customer whose name begins so is no total: its figure is not the sum of those above.
  const [name] = await tablesIn(csv('Customer,Amount\nAda,5\nTotal Wine,7\nBen,9\n'));
  assert.equal(name?.totals, 'none');
  const [index] = await tablesIn(csv('No,City\n1,Rom\n2,Oslo\n3,Wien\n'));
  assert.equal(index?.totals, 'none', '1, 2, 3 are the numbers of the rows');
  const [formula] = await tablesIn(
    oneSheet([
      ['Item', 'Sales'],
      ['a', 10],
      ['b', 25],
      [null, { f: 'SUM(B2:B3)' }],
    ]),
  );
  assert.equal(formula?.totals, 'maybe', 'a formula that adds, though nothing is stored');
});

test('tables: heads over two rows, a title, columns without a name and names that come twice', async () => {
  const [t] = await tablesIn(
    oneSheet(
      [
        ['Report of the year', null, null, null, null],
        ['Product', 'North', null, 'South', null],
        [null, 'Units', 'Price', 'Units', 'Price'],
        ['Lamp', 4, 19.5, 3, 18],
        ['Desk', 1, 240, 2, 230],
      ],
      { merges: ['A2:A3', 'B2:C2', 'D2:E2'] },
    ),
  );
  assert.deepEqual([t?.id, t?.headerRows, t?.rows], ['Data!A2:E5', 2, 2]);
  assert.deepEqual(
    t?.columns.map((c) => c.name),
    ['Product', 'North Units', 'North Price', 'South Units', 'South Price'],
  );
  // Another program leaves the first column of its index without a name.
  const [index] = await tablesIn(csv(',Amount,Amount\n0,1.5,2.5\n1,3.5,4.5\n'));
  assert.deepEqual(
    index?.columns.map((c) => c.name),
    ['Column A', 'Amount', 'Amount (2)'],
  );
  const [years] = await tablesIn(
    oneSheet([
      ['Product', 2024, 2025, 2026],
      ['Lamp', 5, 6, 7],
    ]),
  );
  assert.deepEqual(
    years?.columns.map((c) => c.name),
    ['Product', '2024', '2025', '2026'],
  );
});

test('tables: numbers that belong to no table are named, so that nobody takes the table for all there is', async () => {
  const map = await describe(oneSheet([['Item', 'Qty'], ['a', 1], ['b', 2], [], ['c', 7], ['d', 8]]));
  assert.deepEqual(
    map.sheets[0]?.tables.map((t) => t.id),
    ['Data!A1:B3'],
  );
  assert.match(map.warnings.join(), /Data!A5:B6: numbers without a row of names/);
});

test('describe: hidden parts, merges, protection and what the file keeps are counted; a long map goes on', async () => {
  const wide = Array.from({ length: 90 }, (_, i) => `Column number ${i + 1}`);
  const bytes = makeBook({
    sheets: [
      {
        name: 'My data',
        rows: [wide, wide.map((_, i) => i)],
        hiddenRows: [2],
        hiddenColumns: '2-3',
        isProtected: true,
      },
      {
        name: 'Old',
        rows: [
          ['A', 'B'],
          ['x', { v: 1 }],
        ],
        state: 'veryHidden',
        after: '<conditionalFormatting/>',
      },
    ],
    parts: [
      ['xl/charts/chart1.xml', '<c/>'],
      ['xl/vbaProject.bin', 'x'],
    ],
    names: '<definedName name="Rate">Old!$B$2</definedName>',
  });
  const first = await describe(bytes);
  assert.equal(first.file.kind, 'xlsm');
  assert.deepEqual(first.keeps, ['charts', 'conditional_formats', 'macros', 'names']);
  const [sheet] = first.sheets;
  assert.deepEqual(
    [sheet?.protected, sheet?.hiddenRows, sheet?.hiddenColumns, sheet?.hidden],
    [true, 1, 2, false],
  );
  const names: string[] = [];
  let [map, pages] = [first, 1];
  for (;;) {
    names.push(...map.sheets.flatMap((s) => s.tables.flatMap((t) => t.columns.map((c) => c.name))));
    assert.ok(Buffer.byteLength(JSON.stringify(map)) / 3.5 <= 1500, 'at most 1,500 tokens');
    if (map.next === undefined) break;
    map = await describe(bytes, { after: map.next });
    pages++;
  }
  assert.deepEqual(names, [...wide, 'A', 'B']);
  assert.ok(pages > 1);
  assert.equal(map.sheets.at(-1)?.hidden, true);
  await refuses(
    describe(
      oneSheet([
        ['A', 'B'],
        ['x', 1],
      ]),
      { after: first.next ?? '' },
    ),
    /has changed/,
    'conflict',
  );
});
