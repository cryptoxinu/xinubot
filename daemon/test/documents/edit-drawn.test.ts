import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArrangeRows } from '../../src/documents/edits.ts';
import { Package } from '../../src/documents/package.ts';
import { checkDrawn } from '../../src/documents/verify-drawn.ts';
import { type Content, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { files } from '../fixtures/workbooks/edits.ts';
import { openBook, refuses } from './support/books.ts';
import { type Series, chartIn, chartOf } from './support/drawn.ts';
import { type Added, added, arranged, n } from './support/rows.ts';
import { partsOf, withPart, withParts } from './support/signed-office.ts';

type How = Pick<ArrangeRows, 'remove' | 'sort'>;
const GOODS: Content[][] = [
  ['Item', 'Qty', 'Price'],
  ...[
    ['Tea', 4, 2.5],
    ['Bread', 2, 3],
    ['Salt', 9, 1],
    ['Milk', 1, 1.5],
    ['Rice', 6, 2],
  ],
];
const BELOW: Content[][] = [['Total', { v: 22, f: 'SUM(B2:B6)' }], [], ['North', 5], ['South', 7]];
const TABLE = { sheet: 'Data', range: 'A1:C6', headerRows: 1 };
const NO_SALT: How = { remove: [{ field: 'Item', op: 'eq', value: 'Salt' }] };
const BY_QTY: How = { sort: [{ field: 'Qty', dir: 'asc' }] };
const OATS = { Item: 'Oats', Qty: n(3), Price: n(1) };

const ITEMS = ['Tea', 'Bread', 'Salt', 'Milk', 'Rice'];
const FIRST: Series = {
  name: ['Data!$B$1', ['Qty']],
  names: ['Data!$A$2:$A$6', ITEMS],
  values: ['Data!$B$2:$B$6', [4, 2, 9, 1, 6]],
  labels: ['Data!$C$2:$C$6', [2.5, 3, 1, 1.5, 2]],
};
const ALL: Series[] = [
  FIRST,
  { values: ['Data!$B$7', [22]] },
  { names: ['Data!$A$9:$A$10', ['North', 'South']], values: ['Data!$B$9:$B$10', [5, 7]] },
  { values: ['Sums!$A$1', [22]] },
  { values: ['[0]!Goods', [4, 2, 9, 1, 6]] },
];
const DRAWING =
  '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:absoluteAnchor/></xdr:wsDr>';
const sheetPart = (i: number): string => `xl/worksheets/sheet${i}.xml`;
/** Puts a chart on each of these sheets, by their numbers. */
const withCharts = (book: Buffer, on: readonly number[], chart: string, type = 'chart'): Buffer =>
  on.reduce((bytes, i) => {
    const drawing = `xl/drawings/drawing${i}.xml`;
    const drawn = withParts(bytes, sheetPart(i), [
      { id: 'd1', type: 'drawing', part: drawing, content: DRAWING },
    ]);
    return withParts(drawn, drawing, [{ id: 'c1', type, part: `xl/charts/chart${i}.xml`, content: chart }]);
  }, book);
const book = (rows = [...GOODS, ...BELOW]): Buffer =>
  makeBook({
    sheets: [
      { name: 'Data', rows },
      { name: 'Sums', rows: [[{ v: 22, f: 'SUM(Data!B2:B6)' }]] },
    ],
    names: '<definedName name="Goods">Data!$B$2:$B$6</definedName>',
  });
/** The same chart on the sheet of its rows and on another one. */
const drawn = (): Buffer => withCharts(book(), [1, 2], chartOf(ALL));
const bothIn = (x: Added): string[] => {
  const [a, b] = [1, 2].map((i) => chartIn(x.bytes, `xl/charts/chart${i}.xml`));
  assert.deepEqual(a, b);
  return a ?? [];
};

test('drawn.gone: each reference of a chart ends where the rows end now, and points that may be others go', async () => {
  const x = await arranged(drawn(), TABLE, { ...NO_SALT, ...BY_QTY });
  assert.deepEqual(bothIn(x), [
    'Data!$B$1: Qty',
    'Data!$A$2:$A$5: none',
    'Data!$B$2:$B$5: none',
    'Data!$C$2:$C$5: none',
    'Data!$B$6: none',
    // What stands below went up and shows what it showed.
    'Data!$A$8:$A$9: North, South',
    'Data!$B$8:$B$9: 5, 7',
    'Sums!$A$1: none',
    '[0]!Goods: none',
  ]);
  assert.deepEqual(x.told.notUpdated, []);
  assert.match(x.told.notes.join(), /drawn from the rows as they stand now.*"Data", the chart on "Sums"/);
});

test('drawn.sorted: the references stay, and only the points of the rows go', async () => {
  const x = await arranged(drawn(), TABLE, BY_QTY);
  assert.deepEqual(bothIn(x), [
    'Data!$B$1: Qty',
    ...['Data!$A$2:$A$6: none', 'Data!$B$2:$B$6: none', 'Data!$C$2:$C$6: none'],
    // A sum is the same in every order.
    'Data!$B$7: 22',
    ...['Data!$A$9:$A$10: North, South', 'Data!$B$9:$B$10: 5, 7'],
    ...['Sums!$A$1: 22', '[0]!Goods: none'],
  ]);
});

test('drawn.rows: new rows at the end and between others are in the chart, and what is below goes down', async () => {
  for (const after of [undefined, 3]) {
    const x = await added(drawn(), TABLE, [OATS], after === undefined ? {} : { after });
    assert.deepEqual(
      bothIn(x),
      [
        'Data!$B$1: Qty',
        ...['Data!$A$2:$A$7: none', 'Data!$B$2:$B$7: none', 'Data!$C$2:$C$7: none', 'Data!$B$8: none'],
        ...['Data!$A$10:$A$11: North, South', 'Data!$B$10:$B$11: 5, 7'],
        ...['Sums!$A$1: none', '[0]!Goods: none'],
      ],
      String(after),
    );
    assert.deepEqual(x.told.notUpdated, []);
  }
});

test('drawn.rows: where nothing goes down the chart takes the new rows in, and one of the last rows is named', async () => {
  const last: Series = { values: ['Data!$B$4:$B$6', [9, 1, 6]] };
  const x = await added(withCharts(book(GOODS), [1], chartOf([FIRST, last])), TABLE, [OATS]);
  assert.deepEqual(chartIn(x.bytes), [
    ...['Data!$B$1: Qty', 'Data!$A$2:$A$7: none', 'Data!$B$2:$B$7: none', 'Data!$C$2:$C$7: none'],
    'Data!$B$4:$B$6: 9, 1, 6',
  ]);
  assert.match(x.told.notes.join(), /the new rows are not in the chart on "Data"/);
});

const label = (text: string): string =>
  `<c:dLbls><c:dLbl><c:idx val="1"/><c:tx><c:rich><a:p>${text}</a:p></c:rich></c:tx></c:dLbl></c:dLbls>`;
test('drawn.points: a colour of a single point is named, and a label that somebody typed stops it', async () => {
  const of = (more: string): Buffer => withCharts(book(), [1], chartOf([{ ...FIRST, more }]));
  const x = await arranged(of('<c:dPt><c:idx val="2"/></c:dPt>'), TABLE, BY_QTY);
  assert.match(x.told.notes.join(), /a colour or a label of a single point stays at its place/);
  const typed = of(label('<a:r><a:t>our best</a:t></a:r>'));
  await refuses(arranged(typed, TABLE, BY_QTY), /a label that somebody typed/, 'needs_app');
  await refuses(added(typed, TABLE, [OATS], { after: 3 }), /a label that somebody typed/, 'needs_app');
  // At the end every point keeps its place, and a label out of a cell follows by itself.
  await added(typed, TABLE, [OATS]);
  const field = label('<a:fld type="CELLRANGE"><a:t>[CELLRANGE]</a:t></a:fld><a:r><a:t>, </a:t></a:r>');
  await arranged(of(field), TABLE, BY_QTY);
});

const chart = 'xl/charts/chart1.xml';
test('drawn.refused: a chart of some rows, one of a newer kind and a shape that shows a cell stop it', async (t) => {
  const some = chartOf([{ values: ['Data!$B$2:$B$4', [4, 2, 9]] }]);
  const newer =
    '<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"><cx:f>Data!$B$2:$B$6</cx:f></cx:chartSpace>';
  const shape = withParts(book(), sheetPart(2), [
    {
      ...{ id: 'd1', type: 'drawing', part: 'xl/drawings/drawing1.xml' },
      content: DRAWING.replace('<xdr:absoluteAnchor/>', '<xdr:sp textlink="Data!$B$4"/>'),
    },
  ]);
  const cases: [says: string, old: Buffer, words: RegExp][] = [
    ['some rows', withCharts(book(), [2], some), /the chart on "Sums" speaks of some of the rows/],
    ['a newer kind', withCharts(book(), [1], newer, 'chartEx'), /of a kind that nobody can draw anew/],
    ['a shape', shape, /a shape or a control on "Sums" would be torn/],
  ];
  for (const [says, old, words] of cases)
    await t.test(says, () => refuses(arranged(old, TABLE, BY_QTY), words, 'needs_app'));
});

const cache = 'xl/pivotCache/pivotCacheDefinition1.xml';
const SALES = { sheet: 'Data', range: 'A1:E11', headerRows: 1 };
const NO_LAMPS: How = { remove: [{ field: 'Item', op: 'eq', value: 'Lamp' }] };
const PIVOT = 'the pivot table "PivotTable1" on "Pivot"';
const sales = (from = '', to = '', part = cache): Buffer => {
  const { bytes } = [...files(false)].find((f) => f.file === 'pivot.xlsx') ?? assert.fail('pivot.xlsx');
  const text = partsOf(bytes).get(part) ?? '';
  assert.ok(text.includes(from), from);
  return withPart(bytes, part, text.replace(from, to));
};
const sourceIn = async (x: Added): Promise<string> => {
  const text = await x.part(cache);
  const [, ref = ''] = /<worksheetSource ref="([^"]*)"/.exec(text) ?? [];
  return `${ref}${/^[^]*?<pivotCacheDefinition [^>]* refreshOnLoad="1">/.test(text) ? ' anew' : ''}`;
};
const NEW = { Item: 'Lamp', Qty: n(2), Price: n(2), Note: 'x' };

test('drawn.pivot: its source follows the rows, and the app works it out when it opens the file', async () => {
  const gone = await arranged(sales(), SALES, NO_LAMPS);
  assert.equal(await sourceIn(gone), 'A1:C8 anew');
  assert.deepEqual(gone.told.notUpdated, [PIVOT]);
  for (const after of [undefined, 5]) {
    const x = await added(sales(), SALES, [NEW], after === undefined ? {} : { after });
    assert.equal(await sourceIn(x), 'A1:C12 anew');
    assert.deepEqual(x.told.notUpdated, [PIVOT]);
  }
  // In another order the rows come to the same table.
  const sorted = await arranged(sales(), SALES, BY_QTY);
  assert.equal(await sourceIn(sorted), 'A1:C11');
  assert.deepEqual(sorted.told.notUpdated, []);
  const off = await arranged(sales(' recordCount', ' refreshOnLoad="0" recordCount'), SALES, NO_LAMPS);
  assert.match(await off.part(cache), / refreshOnLoad="1" recordCount/);
});

test('drawn.pivot: where it is not sure that the app works it out rightly, it stays or stops the edit', async () => {
  // The new row has a formula in the fourth column, and no result yet.
  const wide = sales('A1:C11', 'A1:D11');
  const x = await added(wide, SALES, [NEW]);
  assert.equal(await sourceIn(x), 'A1:D11');
  assert.match(x.told.notes.join(), /the new rows are not in the pivot table "PivotTable1"/);
  const between = added(wide, SALES, [NEW], { after: 5 });
  await refuses(between, /it is not sure that the app works it out anew .*no result/, 'needs_app');
  // Rows that stay keep their results.
  assert.equal(await sourceIn(await arranged(wide, SALES, NO_LAMPS)), 'A1:D8 anew');

  const never = sales(' recordCount', ' enableRefresh="0" recordCount');
  await refuses(arranged(never, SALES, NO_LAMPS), /set not to be refreshed/, 'needs_app');
  const locked = sales('</sheetData>', '</sheetData><sheetProtection sheet="1"/>', sheetPart(3));
  await refuses(arranged(locked, SALES, NO_LAMPS), /the protected sheet "Pivot"/, 'needs_app');
  const some = sales('A1:C11', 'A1:C6');
  await refuses(arranged(some, SALES, NO_LAMPS), /PivotTable1.* speaks of some of the rows/, 'needs_app');
});

/** Looks at a file that says it has followed, with the rows of the plan worked out by hand. */
async function looked(old: Buffer, next: Buffer, by: number): Promise<void> {
  const [a, b] = [await Package.open(old), await Package.open(next)];
  const books = { old: await openBook(old), next: await openBook(next) };
  const up = (text: string): string =>
    text.replaceAll(/(?<=\$)(?:6|11)$/g, (row) => String(Number(row) - by));
  await checkDrawn(
    { old: a, next: b, main: 'xl/workbook.xml', books },
    {
      text: up,
      rows: ({ top, bottom }) => [top, bottom - by],
      isOurs: (sheet) => sheet === 'Data',
      isLeftBehind: () => false,
      mayStay: () => false,
    },
  );
}
test('drawn.checked: a chart with a wrong reference or old points does not pass, nor an old pivot table', async () => {
  const old = withCharts(book(GOODS), [1], chartOf([FIRST]));
  const sorted = (await arranged(old, TABLE, BY_QTY)).bytes;
  await looked(old, sorted, 0);
  const changedTo = (bytes: Buffer, series: Series): Buffer => withPart(bytes, chart, chartOf([series]));
  await assert.rejects(looked(old, changedTo(sorted, FIRST), 0), /did not pass its check/);

  const gone = (await arranged(old, TABLE, NO_SALT)).bytes;
  await looked(old, gone, 1);
  const text = partsOf(gone).get(chart) ?? '';
  for (const [from, to] of [
    ['$A$5', '$A$6'],
    ['$B$5', '$B$4'],
    ['$C$5', '$C$6'],
  ] as const)
    await assert.rejects(looked(old, withPart(gone, chart, text.replace(from, to)), 1), /did not pass/, from);

  const [was, now] = [sales(), (await arranged(sales(), SALES, NO_LAMPS)).bytes];
  await looked(was, now, 3);
  const source = partsOf(now).get(cache) ?? '';
  for (const [from, to] of [
    ['A1:C8', 'A1:C11'],
    [' refreshOnLoad="1"', ''],
  ] as const)
    await assert.rejects(
      looked(was, withPart(now, cache, source.replace(from, to)), 3),
      /did not pass/,
      from,
    );
});

test('arrange.shown: each row that goes is named with its values, however many they are', async () => {
  const rows = Array.from({ length: 700 }, (_, i): [string, string] => [
    `N-${i}`,
    i % 2 === 0 ? 'old' : 'new',
  ]);
  const old = oneSheet([['No', 'State'], ...rows]);
  const x = await arranged(
    old,
    { sheet: 'Data', range: 'A1:B701', headerRows: 1 },
    { remove: [{ field: 'State', op: 'eq', value: 'old' }] },
  );
  assert.deepEqual(
    x.seen.diff.map((d) => d.before),
    rows.filter((_, i) => i % 2 === 0).map((r) => r.join(' | ')),
  );
});
