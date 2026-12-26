import assert from 'node:assert/strict';
import { test } from 'node:test';
import { find } from '../../src/documents/query/look.ts';
import { type SheetMade, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, openBook, tablesIn } from './support/books.ts';

const day = (v: number) => ({ v, z: 'dd.mm.yyyy' });
type Case = SheetMade & { is: string[]; headerRows?: number };

/** Sheets as people make them, with where their tables are for a reader. */
const SHEETS: Case[] = [
  {
    name: 'Plain',
    rows: [
      ['Item', 'Qty'],
      ['Lamp', 4],
      ['Desk', 1],
    ],
    is: ['A1:B3'],
  },
  { name: 'Title', rows: [['Sales 2026'], ['Item', 'Qty'], ['Lamp', 4], ['Desk', 1]], is: ['A2:B4'] },
  {
    name: 'Title and gap',
    rows: [['Sales 2026'], [], ['Item', 'Qty'], ['Lamp', 4], ['Desk', 1]],
    is: ['A3:B5'],
  },
  {
    name: 'Moved in',
    from: 4,
    rows: [
      [null, null, 'Item', 'Qty'],
      [null, null, 'Lamp', 4],
      [null, null, 'Desk', 1],
    ],
    is: ['C4:D6'],
  },
  {
    name: 'Two below',
    rows: [['Item', 'Qty'], ['Lamp', 4], [], ['City', 'People'], ['Rom', 7], ['Oslo', 2]],
    is: ['A1:B2', 'A4:B6'],
  },
  {
    name: 'Two beside',
    rows: [
      ['Item', 'Qty', null, 'City', 'People'],
      ['Lamp', 4, null, 'Rom', 7],
      ['Desk', 1, null, 'Oslo', 2],
    ],
    is: ['A1:B3', 'D1:E3'],
  },
  {
    name: 'Groups over',
    rows: [
      ['Item', 'Jan', null, 'Feb', null],
      [null, 'Plan', 'Real', 'Plan', 'Real'],
      ['Lamp', 1, 2, 3, 4],
      ['Desk', 5, 6, 7, 8],
    ],
    merges: ['B1:C1', 'D1:E1'],
    is: ['A1:E4'],
    headerRows: 2,
  },
  {
    name: 'Years',
    rows: [
      ['Item', 2024, 2025, 2026],
      ['Lamp', 1, 2, 3],
      ['Desk', 4, 5, 6],
    ],
    is: ['A1:D3'],
  },
  {
    name: 'Months as days',
    rows: [
      ['Item', day(46023), day(46054), day(46082)],
      ['Lamp', 1, 2, 3],
      ['Desk', 4, 5, 6],
    ],
    is: ['A1:D3'],
  },
  {
    name: 'Only words',
    rows: [
      ['Name', 'City', 'Team'],
      ['Ada', 'Rom', 'Red'],
      ['Ben', 'Oslo', 'Blue'],
    ],
    is: ['A1:C3'],
  },
  {
    name: 'Gaps inside',
    rows: [
      ['Item', 'Qty', 'Note'],
      ['Lamp', 4, null],
      ['Desk', null, 'late'],
      [null, 3, null],
    ],
    is: ['A1:C4'],
  },
  {
    name: 'Unnamed first',
    rows: [
      [null, 'Qty', 'Price'],
      [0, 4, 5.5],
      [1, 1, 7.25],
    ],
    is: ['A1:C3'],
  },
  {
    name: 'Total row',
    rows: [
      ['Item', 'Qty'],
      ['Lamp', 4],
      ['Desk', 1],
      ['Total', { f: 'SUM(B2:B3)', v: 5 }],
    ],
    is: ['A1:B4'],
  },
  { name: 'Total apart', rows: [['Item', 'Qty'], ['Lamp', 4], ['Desk', 1], [], ['Total', 5]], is: ['A1:B3'] },
  {
    name: 'Days first',
    rows: [
      ['Datum', 'Betrag'],
      [day(46000), 4.5],
      [day(46001), 1],
    ],
    is: ['A1:B3'],
  },
  {
    name: 'Note above',
    rows: [
      ['All figures in EUR, unaudited'],
      ['Prepared for the meeting'],
      ['Item', 'Sum'],
      ['Lamp', 4],
      ['Desk', 1],
    ],
    is: ['A3:B5'],
  },
  {
    name: 'Texts as numbers',
    rows: [
      ['Item', 'Qty'],
      ['Lamp', '4'],
      ['Desk', '1'],
    ],
    is: ['A1:B3'],
  },
  { name: 'One column', rows: [['Points'], [3], [5], [8]], is: ['A1:A4'] },
  // The two that code does not see: names that are numbers, and a table that a blank row cuts in two.
  {
    name: 'Numbers as names',
    rows: [
      [1, 2, 3],
      [40, 50, 60],
      [70, 80, 90],
    ],
    is: ['A1:C3'],
  },
  {
    name: 'Cut in two',
    rows: [['Item', 'Qty'], ['Lamp', 4], ['Desk', 1], [], ['Rug', 7], ['Vase', 9]],
    is: ['A1:B6'],
  },
];

test('tables.find: at least 18 of 20 sheets are read as a person reads them, and a range corrects the others', async () => {
  const missed: string[] = [];
  for (const { is, headerRows = 1, ...sheet } of SHEETS) {
    const bytes = makeBook({ sheets: [sheet] });
    const found = await tablesIn(bytes);
    const same =
      JSON.stringify(found.map((t) => [t.range, t.headerRows])) ===
      JSON.stringify(is.map((r) => [r, headerRows]));
    if (same) continue;
    missed.push(sheet.name);
    for (const range of is) {
      const last = sheet.rows[0]?.length === 3 ? '3' : 'Qty';
      const r = await ask(bytes, {
        table: { sheet: sheet.name, range, headerRows },
        totals: 'keep',
        measures: [{ fn: 'sum', column: last, as: 's' }],
      });
      assert.deepEqual(r.rows, [[{ n: last === '3' ? '150' : '21' }]], sheet.name);
    }
  }
  assert.equal(SHEETS.length, 20);
  assert.deepEqual(missed, ['Numbers as names', 'Cut in two']);
});

test('find: a text or a value is found in every cell with its column, hidden ones too, and the rest is counted', async () => {
  const bytes = oneSheet(
    [
      ['Item', 'Price', 'Day'],
      ['Red lamp', { v: 1234.5, z: '#,##0.00' }, day(46000)],
      ['Blue LAMP', 7, day(46001)],
      [],
      [null, null, null, 'lamp oil'],
    ],
    { hiddenRows: [3] },
  );
  const look = async (o: Parameters<typeof find>[1]) => find(await openBook(bytes), o);
  const lamps = await look({ text: 'lamp' });
  assert.deepEqual(
    lamps.hits.map((h) => [h.ref, h.column, h.table]),
    [
      ['A2', 'Item', 'Data!A1:C3'],
      ['A3', 'Item', 'Data!A1:C3'],
      ['D5', undefined, undefined],
    ],
  );
  assert.deepEqual(
    (await look({ value: '1234.50' })).hits.map((h) => h.ref),
    ['B2'],
  );
  assert.deepEqual(
    (await look({ text: '1,234' })).hits.map((h) => h.ref),
    ['B2'],
    'as the app shows it',
  );
  assert.deepEqual(
    (await look({ value: '2025-12-09' })).hits.map((h) => h.ref),
    ['C2'],
  );
  const one = await look({ text: 'lamp', limit: 1 });
  assert.deepEqual([one.hits.length, one.total], [1, 3]);
  assert.match(one.more ?? '', /2 more/);
  assert.equal((await look({ text: 'chair' })).total, 0);
});
