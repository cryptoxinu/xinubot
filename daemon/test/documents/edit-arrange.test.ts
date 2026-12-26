import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { ArrangeRows } from '../../src/documents/edits.ts';
import { type Content, type SheetMade, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { said, words } from '../support/core-tools.ts';
import { csv, refuses } from './support/books.ts';
import { DEARER, editTools, made } from './support/edits.ts';
import { type Added, arranged, changed, n, partIn } from './support/rows.ts';
import { withPart, withParts } from './support/signed-office.ts';

type How = Pick<ArrangeRows, 'remove' | 'sort'>;
const SHEET = 'xl/worksheets/sheet1.xml';
/** 2026-03-01 is day 46082 of Excel. */
const day = (d: number): Content => ({ v: 46081 + d, z: 'yyyy-mm-dd' });
const paid = (v: number): Content => ({ v, z: '#,##0.00' });
const ORDERS: Content[][] = [
  ['Order', 'Status', 'Date', 'Amount'],
  ['A-1', 'open', day(9), paid(40)],
  ['A-2', 'Cancelled', day(2), paid(15.5)],
  ['A-3', 'open', day(4), paid(7)],
  ['A-4', 'paid', day(1), paid(120)],
  ['A-5', 'cancelled', day(3), paid(1)],
  ['A-6', 'open', day(4), paid(33)],
];
const TABLE = 'Data!A1:D7';
const GONE: How = { remove: [{ field: 'Status', op: 'eq', value: 'cancelled' }] };
const BY_DATE: How = { sort: [{ field: 'Date', dir: 'asc' }] };
const CLEAN: How = { ...GONE, ...BY_DATE };
/** What they come to, worked out by hand. A-3 and A-6 are of one day, so they stand as they stood. */
const CLEANED = [
  'Order|Status|Date|Amount',
  'A-4|paid|2026-03-01|120.00',
  'A-3|open|2026-03-04|7.00',
  'A-6|open|2026-03-04|33.00',
  'A-1|open|2026-03-09|40.00',
];
const rowsIn = (x: Added, last: number, columns = 'ABCD'): Promise<string[]> =>
  Promise.all(
    Array.from({ length: last }, async (_, i) =>
      (await Promise.all([...columns].map((c) => x.at('Data', `${c}${i + 1}`)))).join('|'),
    ),
  );

/** One row is higher than the others, which belongs to it and not to its place. */
async function orders(o: Partial<SheetMade> = {}): Promise<Buffer> {
  const old = oneSheet(ORDERS, o);
  const text = await partIn(old, SHEET);
  return withPart(old, SHEET, text.replace('<row r="5">', '<row r="5" ht="40" customHeight="1">'));
}

test('arrange.both: the cancelled ones go, the others stand by their date, and each row keeps all that it had', async () => {
  const old = await orders({
    tables: [{ name: 'Orders', ref: 'A1:D7' }],
    after:
      '<conditionalFormatting sqref="A2:D7"><cfRule type="expression" dxfId="0" priority="1"><formula>$D2&gt;100</formula></cfRule></conditionalFormatting>' +
      '<dataValidations count="1"><dataValidation type="decimal" sqref="D2:D7"><formula1>0</formula1></dataValidation></dataValidations>',
  });
  const x = await arranged(old, 'Orders', CLEAN);
  assert.deepEqual(await rowsIn(x, 7), [...CLEANED, '|||', '|||']);
  const text = await x.part(SHEET);
  assert.match(text, /<row r="2" ht="40" customHeight="1"><c r="A2"/);
  assert.match(text, /sqref="A2:D5".*\$D2&gt;100.*sqref="D2:D5"/);
  assert.match(await x.part('xl/tables/table1.xml'), /ref="A1:D5"/);
  assert.deepEqual(
    x.seen.diff.map((d) => `${d.ref}: ${d.before} > ${d.after}`),
    [
      'A3:D3: A-2 | Cancelled | 2026-03-02 | 15.50 > taken out',
      'A6:D6: A-5 | cancelled | 2026-03-03 | 1.00 > taken out',
      'A5:D5: A-4 | paid | 2026-03-01 | 120.00 > goes to row 2',
      'A4:D4: A-3 | open | 2026-03-04 | 7.00 > goes to row 3',
      'A7:D7: A-6 | open | 2026-03-04 | 33.00 > goes to row 4',
      'A2:D2: A-1 | open | 2026-03-09 | 40.00 > goes to row 5',
    ],
  );
  assert.deepEqual([x.seen.counts, x.seen.stale], [{ removed: 2, moved: 4 }, []]);
  assert.deepEqual(x.told.notes, ['2 of 6 rows go, and 4 stay']);
});

test('arrange.names: a name for all of the rows ends where they end now, and one for the names above them stays', async () => {
  const names =
    '<definedName name="All">Data!$A$1:$D$7</definedName><definedName name="Heads">Data!$A$1:$D$1</definedName>';
  const x = await arranged(oneSheet(ORDERS, { book: { names } }), TABLE, GONE);
  assert.match(await x.part('xl/workbook.xml'), />Data!\$A\$1:\$D\$5<.*>Data!\$A\$1:\$D\$1</);
  // Those that stay go up as they stood, so none of them has moved.
  assert.deepEqual(x.seen.counts, { removed: 2, moved: 0 });
});

test('arrange.order: words stand as in a dictionary, and a row without a value comes last both ways', async () => {
  const old = oneSheet([
    ['No', 'Name'],
    ...['Zelt', 'Ärmel', null, 'arm', 'Arm ring', 'Zelt'].map((name, i) => [i + 1, name]),
  ]);
  const by = async (dir: 'asc' | 'desc'): Promise<string[]> =>
    (await rowsIn(await arranged(old, 'Data!A1:B7', { sort: [{ field: 'Name', dir }] }), 7, 'AB')).slice(1);
  assert.deepEqual(await by('asc'), ['4|arm', '5|Arm ring', '2|Ärmel', '1|Zelt', '6|Zelt', '3|']);
  assert.deepEqual(await by('desc'), ['1|Zelt', '6|Zelt', '2|Ärmel', '5|Arm ring', '4|arm', '3|']);
});

test('arrange.csv: lines go and change places to the byte, and the end of the file stays as it was', async () => {
  const name = 'orders.csv';
  const lines = [
    'Order;Status;Date;Note',
    'A-1;open;2026-03-09;"a;b"',
    'A-2;Cancelled;2026-03-02;',
    'A-3;"open";2026-03-01;"say ""hi"""',
    'A-4;open;2026-03-05;Käse',
  ];
  const text = (...of: number[]): Buffer => csv(of.map((i) => lines[i]).join('\r\n'));
  const x = await arranged(text(0, 1, 2, 3, 4), 'Sheet1!A1:D5', CLEAN, { name });
  assert.equal(x.bytes.toString(), text(0, 3, 4, 1).toString());

  const goods = csv('Item,Qty\nTea,2\nBread,3\nSalt,4\nTotal,9\n');
  const y = await arranged(
    goods,
    'Sheet1!A1:B5',
    { remove: [{ field: 'Item', op: 'eq', value: 'Bread' }] },
    { name },
  );
  assert.equal(y.bytes.toString(), 'Item,Qty\nTea,2\nSalt,4\nTotal,9\n');
  assert.deepEqual(y.seen.stale, ['Sheet1!B4 (9) is a typed total and still counts the rows that go']);
});

const LINK = '<hyperlinks><hyperlink ref="A3" location="Data!A1" display="x"/></hyperlinks>';
const cells = (sqref: string, formula: string): string =>
  `<conditionalFormatting sqref="${sqref}"><cfRule type="expression" dxfId="0" priority="1"><formula>${formula}</formula></cfRule></conditionalFormatting>`;
const named = (formula: string): Partial<SheetMade> & { book: { names: string } } => ({
  book: { names: `<definedName name="Some">${formula}</definedName>` },
});
const ANCHOR =
  '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:row>FROM</xdr:row></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:row>TO</xdr:row></xdr:to></xdr:twoCellAnchor></xdr:wsDr>';
const drawn = (from: number, to: number): Buffer =>
  withParts(oneSheet(ORDERS), SHEET, [
    {
      ...{ id: 'd1', type: 'drawing', part: 'xl/drawings/drawing1.xml' },
      content: ANCHOR.replace('FROM', String(from)).replace('TO', String(to)),
    },
  ]);
const CHART =
  '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:ser><c:val><c:numRef><c:f>Data!$D$2:$D$7</c:f></c:numRef></c:val></c:ser></c:chartSpace>';

test('arrange.refused: what names some of the rows, or would be torn from them, stops it with one sentence', async (t) => {
  const more = (...rows: Content[][]): Content[][] => [...ORDERS, ...rows];
  const cases: [says: string, old: Buffer, how: How, words: RegExp][] = [
    [
      'a formula in a row',
      oneSheet(ORDERS.map((r, i) => (i === 3 ? [...r.slice(0, 3), { v: 7, f: '3+4' }] : r))),
      ...([BY_DATE, /Data!D4 is a formula in the rows/] as const),
    ],
    [
      'a sum below',
      oneSheet(more(['Total', null, null, { v: 216.5, f: 'SUM(D2:D7)' }])),
      ...([BY_DATE, /the formula Data!D8 reads the rows/] as const),
    ],
    [
      'a formula of another sheet',
      makeBook({
        sheets: [
          { name: 'Data', rows: ORDERS },
          { name: 'Sums', rows: [[{ v: 15.5, f: 'Data!D3' }]] },
        ],
      }),
      ...([BY_DATE, /the formula Sums!A1 reads the rows/] as const),
    ],
    [
      'a formula that finds its cells itself',
      makeBook({
        sheets: [
          { name: 'Data', rows: ORDERS },
          { name: 'Sums', rows: [[{ v: 15.5, f: 'INDIRECT("Data!D3")' }]] },
        ],
      }),
      ...([BY_DATE, /nobody can say which cells the formula Sums!A1 reads/] as const),
    ],
    ['a name for one row', oneSheet(ORDERS, named('Data!$D$3')), BY_DATE, /the name "Some" speaks of some/],
    ['merged cells', oneSheet(ORDERS, { merges: ['C3:D3'] }), BY_DATE, /the merged cells C3:D3/],
    [
      'a format for some rows',
      oneSheet(ORDERS, { after: cells('D2:D4', '$D2&gt;9') }),
      BY_DATE,
      /of some of/,
    ],
    [
      'a format that looks at the row above',
      oneSheet(ORDERS, { after: cells('D2:D7', '$D2&gt;$D1') }),
      ...([BY_DATE, /format with a rule on "Data" looks at the rows/] as const),
    ],
    ['a link', oneSheet(ORDERS, { after: LINK }), BY_DATE, /A3 is a link/],
    [
      'the end of a page',
      oneSheet(ORDERS, { after: '<rowBreaks count="1"><brk id="4" max="16383" man="1"/></rowBreaks>' }),
      ...([BY_DATE, /a page of "Data" ends/] as const),
    ],
    ['a hidden row', oneSheet(ORDERS, { hiddenRows: [4] }), BY_DATE, /1 row of .* is hidden/],
    ['a protected sheet', oneSheet(ORDERS, { isProtected: true }), BY_DATE, /protected/],
    [
      'something beside it',
      oneSheet(more().map((r, i) => (i === 3 ? [...r, null, 'look'] : r))),
      BY_DATE,
      /F4/,
    ],
    ['a picture over it', drawn(2, 5), BY_DATE, /a picture or a chart stands over/],
    [
      'a chart of it',
      withParts(drawn(20, 30), 'xl/drawings/drawing1.xml', [
        { id: 'c1', type: 'chart', part: 'xl/charts/chart1.xml', content: CHART },
      ]),
      ...([BY_DATE, /the chart on "Data" shows the rows/] as const),
    ],
    ['something below', oneSheet(more([], ['Checked'])), GONE, /something stands below the table/],
    [
      'names written once',
      oneSheet([
        ['Region', 'Item', 'Qty'],
        ...[
          ['North', 'Tea', 2],
          [null, 'Salt', 7],
          ['South', 'Bread', 4],
          [null, 'Milk', 1],
        ],
      ]),
      ...([{ sort: [{ field: 'Qty', dir: 'asc' }] }, /"Region" is written once for several rows/] as const),
    ],
  ];
  for (const [says, old, how, reason] of cases)
    await t.test(says, async () => {
      const table =
        says === 'names written once' ? 'Data!A1:C5' : { sheet: 'Data', range: 'A1:D7', headerRows: 1 };
      await refuses(arranged(old, table, how), reason, 'needs_app');
    });
  await t.test(
    'a picture and a remark below the rows are no matter where rows only change places',
    async () => {
      await arranged(drawn(20, 30), TABLE, BY_DATE);
      await arranged(oneSheet(more([], ['Checked'])), TABLE, BY_DATE);
    },
  );
});

test('arrange.unsure: conditions that meet nothing, everything, or a cell that says nothing are sent back', async () => {
  const old = oneSheet(ORDERS);
  const error = oneSheet(ORDERS.map((r, i) => (i === 3 ? [...r.slice(0, 3), { v: '#N/A', t: 'e' }] : r)));
  const where = (field: string, op: 'eq' | 'gt' | 'not_empty', value?: string | number): How => ({
    remove: [{ field, op, ...(value === undefined ? {} : { value }) }],
  });
  await refuses(arranged(old, TABLE, where('Status', 'eq', 'lost')), /no row of .* meets these conditions/);
  await refuses(arranged(old, TABLE, where('Status', 'not_empty')), /none would stay/);
  await refuses(arranged(old, TABLE, where('State', 'eq', 'open')), /no column "State"/);
  await refuses(arranged(old, TABLE, { sort: [{ field: 'Order', dir: 'asc' }] }), /in this order already/);
  await refuses(
    arranged(error, TABLE, where('Amount', 'gt', 10)),
    /1 cell cannot say whether its row goes: D4/,
  );
  await refuses(arranged(old, TABLE, {}), /give `remove`, `sort` or both/);
  const both = changed(old, [
    { op: 'arrange', table: TABLE, ...GONE },
    { op: 'set', sheet: 'Data', cells: [{ ref: 'D2', value: n(41) }] },
  ]);
  await refuses(both, /an edit of its own/);
});

test('arrange.checked: a row that lost something on its way, or stands elsewhere, does not pass', async () => {
  const old = await orders();
  const spoiled = (from: string, to: string): Promise<Added> =>
    arranged(old, TABLE, CLEAN, {
      spoil: async (bytes) => {
        const text = await partIn(bytes, SHEET);
        assert.ok(text.includes(from));
        return withPart(bytes, SHEET, text.replace(from, to));
      },
    });
  await arranged(old, TABLE, CLEAN);
  await refuses(spoiled('ht="40"', 'ht="41"'), /did not pass its check/, 'tool_failed');
  await refuses(spoiled('<v>33</v>', '<v>34</v>'), /did not pass its check/, 'tool_failed');
  await refuses(spoiled('r="4"', 'r="6"'), /did not pass its check/, 'tool_failed');
});

test('arrange.asks: the owner sees which rows go and which move before it happens, and Undo brings all back', async (t) => {
  const x = await editTools(t);
  const old = await orders();
  x.put('papers/orders.xlsx', old);
  const path = x.path('orders.xlsx');
  const w = await x.p.atWork();
  const changes = [{ op: 'arrange', table: TABLE, ...CLEAN }] as unknown as JsonObject[];
  const c = await x.edit(w, path, { changes });
  assert.equal(c.wait?.needs, 'approval', words(c));
  const card = JSON.stringify(x.p.card(x.actionOf(c).id).body);
  assert.match(card, /A3:D3: A-2 \| Cancelled \| 2026-03-02 \| 15\.50 → taken out/);
  assert.match(card, /A5:D5: A-4 .* → goes to row 2/);
  assert.deepEqual(x.bytes('orders.xlsx'), old, 'nothing has happened yet');

  const done = said(await x.answer(w, c));
  assert.deepEqual([done['state'], done['counts']], ['done', { removed: 2, moved: 4 }]);
  const all = said(
    await x.call(w, 'sheet', {
      ...{ op: 'query', source: { path } },
      query: { table: 'Data!A1:D5', columns: ['Order'] },
    }),
  );
  assert.deepEqual(all['rows'], [['A-4'], ['A-3'], ['A-6'], ['A-1']]);
  await x.undo();
  assert.deepEqual(x.bytes('orders.xlsx'), old);
  // Another change of the same file goes on without a question, as before.
  x.put(
    'papers/prices.xlsx',
    oneSheet([
      ['Item', 'Price'],
      ['Tea', 4],
    ]),
  );
  made(await x.edit(w, x.path('prices.xlsx'), DEARER));
});
