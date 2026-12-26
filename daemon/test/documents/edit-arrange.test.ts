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
  // No amount is the sum of others: the reader would take its row for a total.
  ['A-1', 'open', day(9), paid(40.25)],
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
  'A-1|open|2026-03-09|40.25',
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
      // A-3 is the second of those that stay, before and afterwards.
      'A7:D7: A-6 | open | 2026-03-04 | 33.00 > goes to row 4',
      'A2:D2: A-1 | open | 2026-03-09 | 40.25 > goes to row 5',
    ],
  );
  assert.deepEqual([x.seen.counts, x.seen.stale], [{ removed: 2, moved: 3, derived: 0 }, []]);
  assert.deepEqual(x.told.notes, ['2 of 6 rows go, and 4 stay']);
});

test('arrange.names: a name for all of the rows ends where they end now, and one for the names above them stays', async () => {
  const names =
    '<definedName name="All">Data!$A$1:$D$7</definedName><definedName name="Heads">Data!$A$1:$D$1</definedName>';
  const x = await arranged(oneSheet(ORDERS, { book: { names } }), TABLE, GONE);
  assert.match(await x.part('xl/workbook.xml'), />Data!\$A\$1:\$D\$5<.*>Data!\$A\$1:\$D\$1</);
  // Those that stay go up as they stood, so none of them has moved.
  assert.deepEqual(x.seen.counts, { removed: 2, moved: 0, derived: 0 });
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

/** Each order with its sum, their total, and what else a workbook hangs on them. */
const line = (at: number, qty: number, price: number): Content[] => [
  ...(ORDERS[at] ?? []).slice(0, 3),
  ...[qty, price],
  {
    v: qty * price,
    ...(at === 1 ? { f: 'D2*E2', fa: 't="shared" ref="F2:F7" si="0"' } : { f: '', fa: 't="shared" si="0"' }),
  },
];
const COUNTED: Content[][] = [
  ['Order', 'Status', 'Date', 'Qty', 'Price', 'Sum'],
  ...[line(1, 2, 20.25), line(2, 1, 15.5), line(3, 7, 1), line(4, 3, 40), line(5, 2, 0.5), line(6, 3, 11)],
];
const LAST = [
  ['Total', null, null, { v: 18, f: 'SUM(D2:D7)' }, null, { v: 217, f: 'SUM(F2:F7)' }],
  [],
  ['Half of it', null, null, null, null, { v: 108.5, f: 'F8*0.5' }],
  ['Checked by nobody'],
] satisfies Content[][];
const linked = (): Buffer => {
  const book = makeBook({
    sheets: [
      {
        ...{ name: 'Data', rows: [...COUNTED, ...LAST], merges: ['A11:B11'] },
        after: '<hyperlinks><hyperlink ref="A10" location="Data!A8" display="x"/></hyperlinks>',
      },
      {
        name: 'Sums',
        rows: [
          [{ v: 217, f: 'SUM(Data!F2:F7)' }],
          [{ v: 217, f: 'Data!F8' }],
          [{ v: 3, f: 'COUNTIF(Data!$B:$B,"open")' }],
          [{ v: 2, f: '1+1' }],
        ],
      },
    ],
  });
  const chain = [
    ...['F10', 'F8', 'D8', 'F7', 'F6', 'F5', 'F4', 'F3', 'F2'].map((c, i) => [c, i === 0 ? ' i="1"' : '']),
    ...['A1', 'A2', 'A3', 'A4'].map((c, i) => [c, i === 0 ? ' i="2"' : '']),
  ];
  return withParts(book, 'xl/workbook.xml', [
    {
      ...{ id: 'c1', type: 'calcChain', part: 'xl/calcChain.xml' },
      content: `<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${chain.map(([c = '', i = '']) => `<c r="${c}"${i}/>`).join('')}</calcChain>`,
    },
  ]);
};
const COUNTED_TABLE = { sheet: 'Data', range: 'A1:F7', headerRows: 1 };

test('arrange.follows: formulas go with their rows, and totals, other sheets and all that stands below follow', async () => {
  const x = await arranged(linked(), COUNTED_TABLE, CLEAN);
  assert.deepEqual(await rowsIn(x, 9, 'ACDEF'), [
    'Order|Date|Qty|Price|Sum',
    'A-4|2026-03-01|3|40|=D2*E2',
    'A-3|2026-03-04|7|1|=D3*E3',
    'A-6|2026-03-04|3|11|=D4*E4',
    'A-1|2026-03-09|2|20.25|=D5*E5',
    'Total||=SUM(D2:D5)||=SUM(F2:F5)',
    '||||',
    'Half of it||||=F6*0.5',
    'Checked by nobody||||',
  ]);
  const text = await x.part(SHEET);
  // The sum of a row is what it was. What hangs on the rows that went has none until the app works it out.
  assert.deepEqual(
    [...text.matchAll(/<c r="([DF]\d)"[^>]*><f[^>]*>[^<]*<\/f>(?:<v>([^<]*)<\/v>)?/g)].map(
      ([, ref = '', v = 'none']) => `${ref} ${v}`,
    ),
    ['F2 120', 'F3 7', 'F4 33', 'F5 40.5', 'D6 none', 'F6 none', 'F8 none'],
  );
  assert.match(await x.part('xl/workbook.xml'), /<calcPr fullCalcOnLoad="1"/);
  assert.match(text, /<mergeCell ref="A9:B9"\/>.*<hyperlink ref="A8" location="Data!A6"/);
  assert.deepEqual(await Promise.all(['A1', 'A2', 'A3', 'A4'].map((c) => x.at('Sums', c))), [
    ...['=SUM(Data!F2:F5)', '=Data!F6', '=COUNTIF(Data!$B:$B,"open")', '=1+1'],
  ]);
  const order = [...(await x.part('xl/calcChain.xml')).matchAll(/ r="([A-Z]+\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['F8', 'F6', 'D6', 'F4', 'F2', 'F3', 'F5', 'A1', 'A2', 'A3', 'A4']);
  assert.deepEqual(x.seen.counts, { removed: 2, moved: 3, derived: 6 });
  assert.deepEqual(
    x.seen.diff.slice(5).map((d) => `${d.sheet}!${d.ref}: ${d.before} > ${d.after}${d.derived ?? ''}`),
    [
      'Data!D6: =SUM(D2:D7) > =SUM(D2:D5)',
      'Data!F6: =SUM(F2:F7) > =SUM(F2:F5)',
      'Sums!A1: =SUM(Data!F2:F7) > =SUM(Data!F2:F5)',
      'Data!F8: 108.5 > value_removed',
      'Sums!A2: 217 > value_removed',
      'Sums!A3: 3 > value_removed',
    ],
  );
});

test('arrange.sorted: a total of all rows is the same in every order and keeps its value', async () => {
  const x = await arranged(linked(), COUNTED_TABLE, BY_DATE);
  assert.match(await x.part(SHEET), /<f[^>]*>SUM\(F2:F7\)<\/f><v>217<\/v>/);
  // Only a formula of which nobody can say that is worked out again.
  assert.deepEqual(x.seen.counts, { removed: 0, moved: 5, derived: 1 });
  assert.match(await x.part('xl/worksheets/sheet2.xml'), /<c r="A1"><f >SUM\(Data!F2:F7\)<\/f><v>217</);
});

test('arrange.named: a named table keeps its total, and formulas that name its columns stay as they are', async () => {
  const names = ['Order', 'Status', 'Date', 'Qty', 'Price', 'Sum'];
  const own = 'Orders[[#This Row],[Qty]]*Orders[[#This Row],[Price]]';
  const made = oneSheet(
    [
      ...COUNTED.map((r, i) => (i === 0 ? r : [...r.slice(0, 5), { ...(r[5] as object), f: own, fa: '' }])),
      ['Total', null, null, null, null, { v: 217, f: 'SUBTOTAL(109,Orders[Sum])' }],
      [{ v: 'Sum', f: 'Orders[[#Headers],[Sum]]' }],
    ],
    { tables: [{ name: 'Orders', ref: 'A1:F8', totals: 1 }] },
  );
  const part = 'xl/tables/table1.xml';
  const columns = names.map((name, i) => {
    const formula = i === 5 ? `<calculatedColumnFormula>${own}</calculatedColumnFormula>` : '';
    return `<tableColumn id="${i + 1}" name="${name}">${formula}</tableColumn>`;
  });
  const old = withPart(
    made,
    part,
    (await partIn(made, part)).replace(
      /\/>$/,
      `><autoFilter ref="A1:F7"/><tableColumns count="6">${columns.join('')}</tableColumns></table>`,
    ),
  );
  const x = await arranged(old, 'Orders', CLEAN);
  assert.match(await x.part(part), /<table [^>]*ref="A1:F6"[^>]*><autoFilter ref="A1:F5"\/>/);
  assert.deepEqual(await rowsIn(x, 7, 'AF'), [
    ...['Order|Sum', `A-4|=${own}`, `A-3|=${own}`, `A-6|=${own}`, `A-1|=${own}`],
    ...['Total|=SUBTOTAL(109,Orders[Sum])', '=Orders[[#Headers],[Sum]]|'],
  ]);
  // A formula that names a part of the table counts as one that reads it, so that of the heading is worked out again too.
  assert.deepEqual(x.seen.counts, { removed: 2, moved: 3, derived: 2 });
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
      'a formula that looks at the row above',
      oneSheet(ORDERS.map((r, i) => (i === 3 ? [...r.slice(0, 3), { v: 17, f: 'D3+1.5' }] : r))),
      ...([
        BY_DATE,
        /the formula Data!D4 reads some of the rows that would move or go, and not all/,
      ] as const),
    ],
    [
      'a sum that has all rows of data and stands in one of them',
      oneSheet(ORDERS.map((r, i) => (i === 3 ? [...r.slice(0, 3), { v: 216.75, f: 'SUM(D2:D7)' }] : r))),
      ...([BY_DATE, /the formula Data!D4 reads some/] as const),
    ],
    [
      'a sum of some',
      oneSheet(more(['Total', null, null, { v: 62.75, f: 'SUM(D2:D4)' }])),
      ...([BY_DATE, /the formula Data!D8 reads some of the rows/] as const),
    ],
    [
      'a workbook that is worked out by hand',
      oneSheet(more(['Total', null, null, { v: 216.75, f: 'SUM(D2:D7)' }]), {
        book: { calc: '<calcPr calcMode="manual"/>' },
      }),
      ...([GONE, /calculates only by hand/] as const),
    ],
    [
      'a comment',
      withParts(oneSheet(ORDERS), SHEET, [
        {
          ...{ id: 'n1', type: 'comments', part: 'xl/comments1.xml' },
          content:
            '<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><commentList><comment ref="B3" authorId="0"/></commentList></comments>',
        },
      ]),
      ...([BY_DATE, /a comment stands in the rows/] as const),
    ],
    [
      'a formula of another sheet',
      makeBook({
        sheets: [
          { name: 'Data', rows: ORDERS },
          { name: 'Sums', rows: [[{ v: 15.5, f: 'Data!D3' }]] },
        ],
      }),
      ...([BY_DATE, /the formula Sums!A1 reads some of the rows/] as const),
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
      ...([BY_DATE, /format with a rule on "Data" looks at other rows/] as const),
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
    ['a picture over it', drawn(2, 5), BY_DATE, /a picture stands over/],
    [
      'a chart of it',
      withParts(drawn(20, 30), 'xl/drawings/drawing1.xml', [
        { id: 'c1', type: 'chart', part: 'xl/charts/chart1.xml', content: CHART },
      ]),
      ...([BY_DATE, /the chart on "Data" shows the rows/] as const),
    ],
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
      { sort: [{ field: 'Qty', dir: 'asc' }] },
      /"Region" is written once for several rows/,
    ],
  ];
  for (const [says, old, how, reason] of cases)
    await t.test(says, async () => {
      const range = says === 'names written once' ? 'A1:C5' : 'A1:D7';
      const table = { sheet: 'Data', range, headerRows: 1 };
      await refuses(arranged(old, table, how), reason, 'needs_app');
    });
  await t.test('a picture below the rows goes up with the cells on which it stands', async () => {
    const drawing = 'xl/drawings/drawing1.xml';
    const places = async (how: How): Promise<string[]> =>
      [...(await (await arranged(drawn(20, 30), TABLE, how)).part(drawing)).matchAll(/row>(\d+)</g)].map(
        ([, row = '']) => row,
      );
    assert.deepEqual(
      [await places(BY_DATE), await places(GONE)],
      [
        ['20', '30'],
        ['18', '28'],
      ],
    );
  });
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

test('arrange.checked: a formula that reads other cells than it should does not pass', async () => {
  const old = linked();
  const spoiled = (part: string, from: string, to: string): Promise<Added> =>
    arranged(old, COUNTED_TABLE, CLEAN, {
      spoil: async (bytes) => {
        const text = await partIn(bytes, part);
        assert.ok(text.includes(from), from);
        return withPart(bytes, part, text.replace(from, to));
      },
    });
  for (const [part, from, to] of [
    [SHEET, 'D2*E2', 'D3*E3'],
    [SHEET, '<v>120</v>', '<v>121</v>'],
    [SHEET, 'SUM(F2:F5)', 'SUM(F2:F4)'],
    [SHEET, 'F6*0.5', 'F8*0.5'],
    [SHEET, 'ref="A9:B9"', 'ref="A8:B8"'],
    [SHEET, 'location="Data!A6"', 'location="Data!A8"'],
    ['xl/worksheets/sheet2.xml', 'Data!F2:F5', 'Data!F2:F7'],
    ['xl/calcChain.xml', 'r="F8"', 'r="F7"'],
  ] as const)
    await refuses(spoiled(part, from, to), /did not pass its check/, 'tool_failed');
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
  assert.deepEqual([done['state'], done['counts']], ['done', { removed: 2, moved: 3, derived: 0 }]);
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
