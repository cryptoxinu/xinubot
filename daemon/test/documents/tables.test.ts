import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sample } from '../../src/documents/query/look.ts';
import { type Content, bookParts, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { writeZip } from '../fixtures/workbooks/zip.ts';
import { ask, csv, describe, openBook, refuses, tablesIn } from './support/books.ts';

const sum = (table: string, column: string) => ({
  table,
  measures: [{ fn: 'sum' as const, column, as: 's' }],
});

test('tables.totals: a last sale of 30 after 10 and 20 may be a total, and a sum gives both figures', async () => {
  const sales = oneSheet([
    ['Item', 'Sales'],
    ['a', 10],
    ['b', 20],
    ['c', 30],
  ]);
  const [t] = await tablesIn(sales);
  assert.deepEqual([t?.id, t?.totals, t?.totalsRef, t?.rows], ['Data!A1:B4', 'maybe', 'A4:B4', 3]);
  const open = await ask(sales, sum('Data!A1:B4', 'Sales'));
  assert.equal(open.exact, false);
  assert.match(`${JSON.stringify(open.rows)} ${open.notes.join()}`, /"60".*"s" is 30\.|"30".*"s" is 60\./);
  const without = await ask(sales, { ...sum('Data!A1:B4', 'Sales'), totals: 'leave_out' });
  assert.deepEqual([without.rows, without.totalsLeftOut], [[[{ n: '30' }]], ['A4:B4']]);
  const kept = await ask(sales, { ...sum('Data!A1:B4', 'Sales'), totals: 'keep' });
  assert.deepEqual([kept.rows, kept.totalsLeftOut], [[[{ n: '60' }]], []]);
  const listed = await ask(sales, { table: 'Data!A1:B4' });
  assert.equal(listed.exact, false);
  assert.match(listed.notes.join(), /1 row .*A4:B4\. With.* there are \d rows/);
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
  assert.deepEqual([p?.totals, p?.totalsRef, p?.rows], ['marked', 'A4:B4,A7:B7,A8:B8', 4]);
  const all = await ask(parts, sum(p?.id ?? '', 'Betrag'));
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

test('tables.totals: a long table of few kinds is looked through for a kind that holds the others', async () => {
  // More rows than one call takes arguments.
  const rows = Array.from({ length: 130_000 }, (_, i) => `K${i % 7},${(i * 7919) % 1000}.${i % 10}`);
  const r = await ask(csv(['Kind,Sum', ...rows].join('\n')), {
    table: 'Sheet1!A1:B130001',
    measures: [{ fn: 'count', as: 'n' }],
  });
  assert.deepEqual([r.rows, r.exact], [[[{ n: '130000' }]], true]);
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
  assert.match(map.warnings.join(), /Data!A1:B3: 2 rows below a blank row were counted: A5:B5, A6:B6/);
  assert.equal(map.exact, false);
  const beside = await describe(oneSheet([['Item', 'Qty'], ['a', 1], ['b', 2], [], [null, null, null, 7]]));
  assert.match(beside.warnings.join(), /1 block of numbers without a row of names: Data!D5/);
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

test('tables: a table that goes on below a blank row says so in each answer about it', async () => {
  const row = (i: number): Content[] => [`k${i}`, i];
  const bytes = oneSheet([
    ['Item', 'Qty'],
    ...[1, 2].map(row),
    [],
    ...Array.from({ length: 12 }, (_, i) => row(i + 3)),
  ]);
  const short = await ask(bytes, sum('Data!A1:B3', 'Qty'));
  assert.deepEqual([short.rows, short.exact], [[[{ n: '105' }]], false]);
  assert.match(short.notes.join(), /12 rows below a blank row were counted: A5:B5.*Without them, "s" is 3\./);
  // With words alone the first of them would be taken for the names of the columns.
  const names = oneSheet([['Name', 'City'], ['Ada', 'Rom'], [], ['Ben', 'Oslo'], ['Eve', 'Bonn']]);
  const [first, ...others] = await tablesIn(names);
  assert.deepEqual([first?.id, first?.rows, others], ['Data!A1:B2', 3, []]);
  assert.match((await ask(names, { table: 'Data!A1:B2' })).notes.join(), /2 rows below a blank row/);
  const whole = await ask(names, { table: { sheet: 'Data', range: 'A1:B5', headerRows: 1 } });
  assert.deepEqual([whole.total, whole.exact], [3, true]);
});

test('tables: rows below a blank row with an empty column between their cells count once', async () => {
  const bytes = oneSheet([
    ['Item', 'Note', 'Qty'],
    ['a', 'x', 1],
    ['b', 'y', 2],
    [],
    ['c', null, 7],
    ['d', null, 8],
  ]);
  const all = await ask(bytes, sum('Data!A1:C3', 'Qty'));
  assert.deepEqual(all.rows, [[{ n: '18' }]]);
  assert.match(
    all.notes.join(),
    /2 rows below a blank row were counted: A5:C5, A6:C6\. Without them, "s" is 3\./,
  );
});

test('tables: the first row of data does not vanish into the names of the columns', async () => {
  const gap = await tablesIn(csv('Name,,City\nAda,x,Rom\nBen,y,Oslo\nEve,z,Bonn\n'));
  assert.deepEqual([gap[0]?.rows, gap[0]?.headerRows], [3, 1]);
  const unsure = oneSheet([
    ['Name', null, 'City'],
    ['First', 'Last', null],
    ['Ada', 'Ives', 'Rom'],
  ]);
  const [t] = await tablesIn(unsure);
  const map = await describe(unsure);
  assert.equal((t?.rows ?? 0) + (t?.headerRows ?? 0), 3, 'no row is lost without a word');
  if (t?.headerRows === 2) assert.equal(map.exact, false);
});

test('query: two currencies are told apart, also where a cell of the column says "n/a"', async () => {
  const money = (v: number, sign: string): Content => ({ v, z: `#,##0.00 "${sign}"` });
  const bytes = oneSheet([
    ['Item', 'Price'],
    ['a', money(1, '€')],
    ['b', money(5, '$')],
    ['c', 'n/a'],
  ]);
  await refuses(ask(bytes, sum('Data!A1:B4', 'Price')), /counts in EUR and \$, which cannot be put together/);
  const parts = await ask(bytes, { ...sum('Data!A1:B4', 'Price'), groupBy: ['Price.unit'] });
  assert.deepEqual([parts.rows.length, parts.exact, parts.leftOut.count], [3, false, 1]);
  assert.match((await ask(bytes, { table: 'Data!A1:B4' })).notes.join(), /counts in EUR, \$/);
});

test('describe: rows that a sheet hides by its default are counted, and a zero has no sign', async () => {
  const parts = bookParts({
    sheets: [
      {
        name: 'Data',
        rows: [
          ['K', 'V'],
          ['a', '#raw:-0.00'],
          ['b', 3],
        ],
      },
    ],
  });
  const hidden = writeZip(
    parts.map(([n, c]) => [
      n,
      n === 'xl/worksheets/sheet1.xml'
        ? String(c).replace('<sheetData>', '<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/><sheetData>')
        : c,
    ]),
  );
  assert.match(
    (await describe(hidden)).warnings.join(),
    /Data: the sheet hides every row that it does not list/,
  );
  const seen = await ask(hidden, { table: 'Data!A1:B3', visibleOnly: true });
  assert.equal(seen.exact, false);
  assert.match(seen.notes.join(), /hides every row that does not say otherwise, and 2 rows here say nothing/);
  const all = await ask(hidden, { table: 'Data!A1:B3' });
  assert.match(all.notes.join(), /so rows that it hides are counted here/);
  const text = csv('K,V\na,-0.00\nb,3.00\n');
  const r = await ask(text, { table: 'Sheet1!A1:B3', measures: [{ fn: 'min', column: 'V', as: 'm' }] });
  assert.doesNotMatch(JSON.stringify(r.rows), /-0/);
});

test('tables.names: each column has a name of its own, also beside one that is written with a number', async () => {
  const bytes = csv('Item,Amount,Amount,Amount (2)\nLamp,1,2,90\nDesk,3,4,91\n');
  const [t] = await tablesIn(bytes);
  assert.deepEqual(
    t?.columns.map((c) => c.name),
    ['Item', 'Amount', 'Amount (3)', 'Amount (2)'],
  );
  const lamp = [null, { n: '1' }, { n: '2' }, { n: '90' }].map((v) => v ?? 'Lamp');
  const listed = await ask(bytes, { table: t?.id ?? '' });
  assert.deepEqual(listed.rows[0], lamp);
  const shown = await sample(await openBook(bytes), { table: t?.id ?? '' });
  assert.deepEqual(
    shown.rows[0]?.map((c) => c.value),
    lamp,
  );
  assert.deepEqual((await ask(bytes, sum(t?.id ?? '', 'Amount (3)'))).rows, [[{ n: '6' }]]);
  assert.deepEqual((await ask(bytes, sum(t?.id ?? '', 'Amount (2)'))).rows, [[{ n: '181' }]]);
});

test('tables.rows: a row with cells on both sides of a chosen range and none in it is no row of it', async () => {
  const table = { sheet: 'Data', range: 'B1:C4', headerRows: 1 };
  const rowsOf = async (inside: Content) => {
    const bytes = oneSheet([
      [null, 'Item', 'Qty'],
      [null, 'Lamp', 4],
      ['x', null, inside, 'y'],
      [null, 'Desk', 1],
    ]);
    const n = await ask(bytes, { table, measures: [{ fn: 'count', as: 'n' }] });
    const listed = await ask(bytes, { table });
    return [n.rows[0]?.[0], listed.total, (await sample(await openBook(bytes), { table })).total];
  };
  assert.deepEqual(await rowsOf(null), [{ n: '2' }, 2, 2]);
  assert.deepEqual(await rowsOf(9), [{ n: '3' }, 3, 3]);
});
