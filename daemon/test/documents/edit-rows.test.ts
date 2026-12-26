import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { AppendRows } from '../../src/documents/edits.ts';
import { DocFault } from '../../src/documents/limits.ts';
import { Package } from '../../src/documents/package.ts';
import {
  type BookMade,
  type Content,
  bookParts,
  makeBook,
  oneSheet,
  relations,
} from '../fixtures/workbooks/book.ts';
import { refusedWith, said } from '../support/core-tools.ts';
import { files } from '../fixtures/workbooks/edits.ts';
import { type Part, writeZip } from '../fixtures/workbooks/zip.ts';
import { DEARER, PRICES, editTools, made } from './support/edits.ts';
import { csv, describe, refuses, tablesIn } from './support/books.ts';
import { type Added, added, n, partIn } from './support/rows.ts';
import { certificate, partsOf, signedBy, textOf, withPart } from './support/signed-office.ts';

const MONEY = '#,##0.00';
/** Three goods with a value that a shared formula works out. */
const goods = (more: Content[][] = []): Content[][] => [
  ['Item', 'Qty', 'Price', 'Value'],
  ['Tea', 2, { v: 4, z: MONEY }, { v: 8, z: MONEY, f: 'B2*C2', fa: 't="shared" ref="D2:D4" si="0"' }],
  ['Bread', 3, { v: 2, z: MONEY }, { v: 6, z: MONEY, f: '', fa: 't="shared" si="0"' }],
  ['Salt', 1, { v: 1.5, z: MONEY }, { v: 1.5, z: MONEY, f: '', fa: 't="shared" si="0"' }],
  ...more,
];
const MILK = { Item: 'Milk', Qty: n(4), Price: n('1.25') };
const RICE = { Item: 'Rice', Qty: n(1), Price: n(3) };
const refs = (x: Added): string[] => x.seen.diff.map((d) => `${d.sheet}!${d.ref} ${d.before} > ${d.after}`);
/** The cells of our sheet as they stand, row by row. */
const rowsOf = async (x: Added, from: number, to: number, columns = 'ABCD'): Promise<string[]> =>
  Promise.all(
    Array.from({ length: to - from + 1 }, async (_, i) =>
      (await Promise.all([...columns].map((c) => x.at('Data', `${c}${from + i}`)))).join('|'),
    ),
  );

test('rows.free: new rows stand under the last one, with its formats and formulas, and whoever reads the table reads them too', async () => {
  const old = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: goods(),
        after:
          '<conditionalFormatting sqref="D2:D4"><cfRule type="expression" dxfId="0" priority="1"><formula>$D2&gt;AVERAGE($D$2:$D$4)</formula></cfRule></conditionalFormatting>' +
          '<dataValidations count="1"><dataValidation type="decimal" sqref="B2:C4"><formula1>0</formula1></dataValidation></dataValidations>',
      },
      {
        name: 'Sums',
        rows: [
          [
            { v: 15.5, f: 'SUM(Data!D2:D4)' },
            { v: 15.5, f: 'SUM(Values)' },
          ],
          [
            { v: 3, f: 'COUNTA(Data!A:A)-1' },
            { v: 6, f: 'Data!D3' },
          ],
          [
            { v: 5, f: 'SUM(Data!B2:B3)' },
            { v: 16.5, f: 'A1+1' },
          ],
        ],
      },
    ],
    names: '<definedName name="Values">Data!$D$2:$D$4</definedName>',
  });
  const x = await added(old, 'Data!A1:D4', [MILK, RICE]);
  assert.deepEqual(await rowsOf(x, 4, 7), [
    'Salt|1|1.50|=B4*C4',
    'Milk|4|1.25|=B5*C5',
    'Rice|1|3.00|=B6*C6',
    '|||',
  ]);
  const sums = ['A1', 'B1', 'A2', 'B2', 'A3', 'B3'].map((r) => x.at('Sums', r));
  assert.deepEqual(await Promise.all(sums), [
    ...['=SUM(Data!D2:D6)', '=SUM(Values)', '=COUNTA(Data!A:A)-1', '=Data!D3', '=SUM(Data!B2:B3)', '=A1+1'],
  ]);
  assert.match(await x.part('xl/workbook.xml'), /Data!\$D\$2:\$D\$6<.*fullCalcOnLoad="1"/);
  const sheet = await x.part('xl/worksheets/sheet1.xml');
  assert.match(sheet, /sqref="D2:D6".*\$D2&gt;AVERAGE\(\$D\$2:\$D\$6\).*sqref="B2:C6"/);
  assert.deepEqual(refs(x), [
    ...['Data!A5  > Milk', 'Data!B5  > 4', 'Data!C5  > 1.25', 'Data!D5  > =B5*C5'],
    ...['Data!A6  > Rice', 'Data!B6  > 1', 'Data!C6  > 3.00', 'Data!D6  > =B6*C6'],
    'Sums!A1 =SUM(Data!D2:D4) > =SUM(Data!D2:D6)',
    ...['Sums!B1 15.5 > ', 'Sums!A2 3 > ', 'Sums!B3 16.5 > '],
  ]);
  assert.deepEqual([x.seen.counts, x.seen.stale], [{ cells: 8, derived: 4 }, []]);
  // Nobody can say whether a sum over some of the rows was meant to grow.
  assert.deepEqual(x.told.notes, []);
});

test('rows.moved: without room all below goes down, and every place that is named goes with it', async () => {
  const old = oneSheet(
    goods([
      ['Total', { v: 6, f: 'SUM(B2:B4)' }, null, { v: 15.5, z: MONEY, f: 'SUM(D2:D4)' }],
      [],
      ['Tax', 0.2, null, { v: 3.1, f: 'D5*B7' }],
      ['All', null, null, { v: 18.6, f: '$D$5+D7' }],
    ]),
    {
      merges: ['A8:B8'],
      after:
        '<conditionalFormatting sqref="D7:D8"><cfRule type="expression" dxfId="0" priority="1"><formula>D7&gt;$B$7</formula></cfRule></conditionalFormatting>' +
        '<hyperlinks><hyperlink ref="A7" location="Data!A8" display="x"/></hyperlinks>',
      book: { names: '<definedName name="Tax">Data!$B$7</definedName>' },
    },
  );
  const x = await added(old, { sheet: 'Data', range: 'A1:D4', headerRows: 1 }, [MILK, RICE]);
  assert.deepEqual(await rowsOf(x, 4, 10), [
    ...['Salt|1|1.50|=B4*C4', 'Milk|4|1.25|=B5*C5', 'Rice|1|3.00|=B6*C6'],
    ...['Total|=SUM(B2:B6)||=SUM(D2:D6)', '|||', 'Tax|0.2||=D7*B9', 'All|||=$D$7+D9'],
  ]);
  const sheet = await x.part('xl/worksheets/sheet1.xml');
  assert.match(sheet, /mergeCell ref="A10:B10"/);
  assert.match(sheet, /sqref="D9:D10".*D9&gt;\$B\$9/);
  assert.match(sheet, /hyperlink ref="A9" location="Data!A10"/);
  assert.match(await x.part('xl/workbook.xml'), /Data!\$B\$9</);
  assert.deepEqual(refs(x).slice(8), [
    ...['Data!B7 =SUM(B2:B4) > =SUM(B2:B6)', 'Data!D7 =SUM(D2:D4) > =SUM(D2:D6)'],
    ...['Data!D9 3.1 > ', 'Data!D10 18.6 > '],
  ]);
});

test('rows.inside: a sum that runs along stays with its row, and a share of the whole takes the new rows in', async () => {
  const old = oneSheet([
    ['Day', 'Paid', 'So far', 'Share', 'Before'],
    [
      ...['Mon', 10, { v: 10, f: 'SUM(B$2:B2)' }, { v: 0.25, f: 'B2/SUM(B$2:B$4)' }],
      { v: 0, f: 'IF(ROW()=2,0,B1)' },
    ],
    [
      'Tue',
      10,
      { v: 20, f: 'SUM(B$2:B3)' },
      { v: 0.25, f: 'B3/SUM(B$2:B$4)' },
      { v: 10, f: 'IF(ROW()=2,0,B2)' },
    ],
    [
      'Wed',
      20,
      { v: 40, f: 'SUM(B$2:B4)' },
      { v: 0.5, f: 'B4/SUM(B$2:B$4)' },
      { v: 10, f: 'IF(ROW()=2,0,B3)' },
    ],
  ]);
  const rows = [{ Day: 'Thu', Paid: n(5) }];
  // The last figure is the sum of all payments, so the row may be a total until somebody says that it is none.
  await refuses(added(old, 'Data!A1:E4', rows), /may be a total/);
  const x = await added(old, { sheet: 'Data', range: 'A1:E4', headerRows: 1 }, rows);
  assert.deepEqual(await rowsOf(x, 2, 5, 'CDE'), [
    '=SUM(B$2:B2)|=B2/SUM(B$2:B$5)|=IF(ROW()=2,0,B1)',
    '=SUM(B$2:B3)|=B3/SUM(B$2:B$5)|=IF(ROW()=2,0,B2)',
    '=SUM(B$2:B4)|=B4/SUM(B$2:B$5)|=IF(ROW()=2,0,B3)',
    '=SUM(B$2:B5)|=B5/SUM(B$2:B$5)|=IF(ROW()=2,0,B4)',
  ]);
  assert.equal(x.seen.counts.derived, 3, 'the shares alone lose their value');
});

test('rows.table: a table that the file names grows with its totals, its filter and the formulas of its columns', async () => {
  const rows = goods([['Total', null, null, { v: 15.5, z: MONEY, f: 'SUBTOTAL(109,Goods[Value])' }]]);
  const book: BookMade = {
    sheets: [
      { name: 'Data', rows, tables: [{ name: 'Goods', ref: 'A1:D5', totals: 1 }] },
      {
        name: 'Sums',
        rows: [
          [
            { v: 15.5, f: 'SUM(Goods[Value])' },
            { v: 4, f: 'ROWS(Goods[#All])-1' },
          ],
        ],
      },
    ],
  };
  const parts = bookParts(book).map(([name, body]): Part =>
    name === 'xl/tables/table1.xml'
      ? [
          name,
          String(body).replace(
            /\/>$/,
            '><autoFilter ref="A1:D4"/><tableColumns count="4"><tableColumn id="1" name="Item"/><tableColumn id="2" name="Qty"/><tableColumn id="3" name="Price"/><tableColumn id="4" name="Value" totalsRowFunction="sum"><calculatedColumnFormula>B2*C2</calculatedColumnFormula></tableColumn></tableColumns></table>',
          ),
        ]
      : [name, body],
  );
  const x = await added(writeZip(parts), 'Goods', [MILK]);
  assert.deepEqual(await rowsOf(x, 4, 6), [
    'Salt|1|1.50|=B4*C4',
    'Milk|4|1.25|=B5*C5',
    'Total|||=SUBTOTAL(109,Goods[Value])',
  ]);
  assert.match(await x.part('xl/tables/table1.xml'), /ref="A1:D6".*<autoFilter ref="A1:D5"/);
  assert.equal(x.seen.counts.derived, 3);
});

test('rows.around: a picture and the order of the formulas go down as well', async () => {
  const parts = bookParts({
    sheets: [
      {
        name: 'Data',
        rows: goods([['Total', null, null, { v: 15.5, f: 'SUM(D2:D4)' }]]),
        after: '<drawing r:id="d1"/>',
      },
    ],
  });
  const anchor = (from: number, to: number): string =>
    `<xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${from}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>7</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${to}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:clientData/></xdr:twoCellAnchor>`;
  const chain = (cells: string[]): string =>
    `<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cells.map((c, i) => `<c r="${c}"${i === 0 ? ' i="1"' : ''}/>`).join('')}</calcChain>`;
  const old = writeZip([
    ...parts.map(([name, body]): Part =>
      name === 'xl/_rels/workbook.xml.rels'
        ? [
            name,
            String(body).replace(
              '</Rel',
              `${relations([['c1', 'calcChain', 'calcChain.xml']])
                .replace(/^[^]*?<Relationships[^>]*>/, '')
                .replace('</Relationships>', '')}</Rel`,
            ),
          ]
        : [name, body],
    ),
    ['xl/worksheets/_rels/sheet1.xml.rels', relations([['d1', 'drawing', '../drawings/drawing1.xml']])],
    [
      'xl/drawings/drawing1.xml',
      `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing">${anchor(1, 9)}${anchor(6, 12)}</xdr:wsDr>`,
    ],
    ['xl/calcChain.xml', chain(['D5', 'D4', 'D3', 'D2'])],
  ]);
  const x = await added(old, 'Data!A1:D5', [MILK, RICE]);
  const drawn = [...(await x.part('xl/drawings/drawing1.xml')).matchAll(/row>(\d+)</g)].map((m) => m[1]);
  assert.deepEqual(drawn, ['1', '9', '8', '14'], 'the one that begins beside the table stays');
  const order = [...(await x.part('xl/calcChain.xml')).matchAll(/ r="([A-Z]+\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['D7', 'D4', 'D3', 'D2', 'D5', 'D6']);
});

test('rows.told: a typed total, a formula that reads only the last row, and a chart that ends there are named', async () => {
  const x = await added(
    makeBook({
      sheets: [
        { name: 'Data', rows: goods([['Total', 6, null, 15.5]]) },
        {
          name: 'Sums',
          rows: [
            [
              { v: 1, f: 'Data!B4' },
              { v: 4, f: 'SUM(Data!B3:B4)' },
            ],
          ],
        },
      ],
    }),
    { sheet: 'Data', range: 'A1:D4', headerRows: 1 },
    [MILK],
  );
  assert.deepEqual(await rowsOf(x, 6, 6), ['Total|6||15.5']);
  assert.match(x.told.notes.join(), /read the old last row and not the new ones.*Sums!A1, Sums!B1/);

  const chart = [...files(false)].find((f) => f.file === 'chart.xlsx') ?? assert.fail('chart.xlsx');
  const [table] = await tablesIn(chart.bytes);
  const y = await added(chart.bytes, table?.id ?? '', [await newRow(chart.bytes, 0)]);
  assert.match(y.told.notes.join(), /the new rows are not in the chart/);
  assert.deepEqual(y.told.notUpdated, []);
});
test('rows.told: a chart and a pivot table that read the data through a name take the new rows in, and are old until the app draws them', async () => {
  const names = '<definedNames><definedName name="Goods">Data!$A$1:$C$11</definedName></definedNames>';
  const parts: Record<string, [part: string, from: string | RegExp, to: string]> = {
    'chart.xlsx': ['xl/charts/chart1.xml', /Data![^<]+/g, 'Goods'],
    'pivot.xlsx': [
      'xl/pivotCache/pivotCacheDefinition1.xml',
      '<worksheetSource ref="A1:C11" sheet="Data"/>',
      '<worksheetSource name="Goods"/>',
    ],
  };
  for (const [file, [part, from, to]] of Object.entries(parts)) {
    const { bytes } = [...files(false)].find((f) => f.file === file) ?? assert.fail(file);
    const text = await partIn(bytes, part);
    const main = (await partIn(bytes, 'xl/workbook.xml')).replace('</sheets>', `</sheets>${names}`);
    const named = text.replace(from, to);
    assert.notEqual(named, text, file);
    const old = withPart(withPart(bytes, part, named), 'xl/workbook.xml', main);
    const table = { sheet: 'Data', range: 'A1:E11', headerRows: 1 };
    const x = await added(old, table, [await newRow(old, 0)]);
    assert.match(await x.part('xl/workbook.xml'), />Data!\$A\$1:\$C\$12</, file);
    assert.match(x.told.notUpdated.join(), /^the (?:chart on "Data"|pivot table "PivotTable1" on "Pivot")$/);
    assert.doesNotMatch(x.told.notes.join(), /the new rows are not in/, file);
  }
});
test('rows.told: records below a blank row leave it open where the table ends, and a total there does not', async () => {
  const [head, ...body] = goods();
  const table = (more: Content[][]): Buffer => oneSheet([head ?? [], ...body, [], ...more]);
  await refuses(added(table([['Milk', 2, 1, 2]]), 'Data!A1:D4', [RICE]), /go on below a blank row/);
  const x = await added(table([['Total', 6, null, 15.5]]), 'Data!A1:D4', [RICE]);
  assert.deepEqual(await rowsOf(x, 5, 7), ['Rice|1|3.00|=B5*C5', '|||', 'Total|6||15.5']);
  assert.match(x.seen.stale.join(), /Data!B7 \(6\) is a typed total/);
});
test('rows.told: a typed total below the table is stale', async () => {
  const old = oneSheet([
    ...[
      ['Item', 'Qty'],
      ['Tea', 2],
      ['Bread', 3],
      ['Salt', 1],
      ['Jam', 4],
      ['Total', 10],
    ],
  ]);
  const x = await added(old, 'Data!A1:B6', [{ Item: 'Milk', Qty: n(4) }]);
  assert.match(x.seen.stale.join(), /Data!B7 \(10\) is a typed total/);
});

test('rows.between: new rows stand behind the row that was named, and all that holds the rows around them holds them too', async () => {
  const old = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: goods([['Total', { v: 6, f: 'SUM(B2:B4)' }, null, { v: 15.5, z: MONEY, f: 'SUM(D2:D4)' }]]),
        after:
          '<conditionalFormatting sqref="D2:D4"><cfRule type="expression" dxfId="0" priority="1"><formula>$D2&gt;9</formula></cfRule></conditionalFormatting>',
      },
      {
        name: 'Sums',
        rows: [
          [
            { v: 15.5, f: 'SUM(All)' },
            { v: 1.5, f: 'Data!D4' },
            { v: 7.5, f: 'SUM(Data!D3:D4)' },
            { v: 8, f: 'SUM(Data!D2:D2)' },
          ],
        ],
      },
    ],
    names: '<definedName name="All">Data!$D$2:$D$4</definedName>',
  });
  const table = { sheet: 'Data', range: 'A1:D4', headerRows: 1 };
  const x = await added(old, table, [MILK, RICE], { after: 2 });
  assert.deepEqual(await rowsOf(x, 2, 7), [
    ...['Tea|2|4.00|=B2*C2', 'Milk|4|1.25|=B3*C3', 'Rice|1|3.00|=B4*C4', 'Bread|3|2.00|=B5*C5'],
    ...['Salt|1|1.50|=B6*C6', 'Total|=SUM(B2:B6)||=SUM(D2:D6)'],
  ]);
  assert.match(await x.part('xl/worksheets/sheet1.xml'), /sqref="D2:D6"/);
  assert.match(await x.part('xl/workbook.xml'), />Data!\$D\$2:\$D\$6</);
  const sums = await x.part('xl/worksheets/sheet2.xml');
  assert.match(sums, /SUM\(All\)<\/f><\/c>/);
  // These read the same cells as before, wherever they stand now.
  assert.match(sums, />Data!D6<\/f><v>1\.5<.*>SUM\(Data!D5:D6\)<\/f><v>7\.5<.*>SUM\(Data!D2:D2\)<\/f><v>8</);
  assert.deepEqual([x.seen.counts, x.told.notes], [{ cells: 8, derived: 3 }, []]);

  const y = await added(csv('a,b\n1,x\n2,y\n'), 'Sheet1!A1:B3', [{ a: n(3), b: 'z' }], {
    ...{ name: 'list.csv', after: 2 },
  });
  assert.equal(y.bytes.toString(), 'a,b\n1,x\n3,z\n2,y\n');
});

test('rows.between: a balance goes on through the new rows, and what no one can say is refused', async () => {
  const day = (row: number, name: string, paid: number, out: number, sums: number[]): Content[] => [
    ...[name, paid, out],
    { v: sums[0] ?? 0, f: row === 2 ? 'B2-C2' : `D${row - 1}+B${row}-C${row}` },
    { v: sums[1] ?? 0, f: `SUM(B$2:B${row})` },
    { v: row - 1, f: 'ROW()-1' },
  ];
  const old = oneSheet([
    ['Day', 'In', 'Out', 'Balance', 'So far', 'No'],
    ...[day(2, 'Mon', 10, 0, [10, 10]), day(3, 'Tue', 5, 2, [13, 15])],
    ...[day(4, 'Wed', 0, 3, [10, 15]), day(5, 'Thu', 7, 1, [16, 22])],
  ]);
  const table = { sheet: 'Data', range: 'A1:F5', headerRows: 1 };
  const row = [{ Day: 'Late', In: n(1), Out: n(2) }];
  const sheet = 'xl/worksheets/sheet1.xml';
  const x = await added(old, table, row, { after: 4 });
  assert.deepEqual(await rowsOf(x, 4, 6, 'ADEF'), [
    'Wed|=D3+B4-C4|=SUM(B$2:B4)|=ROW()-1',
    'Late|=D4+B5-C5|=SUM(B$2:B5)|=ROW()-1',
    'Thu|=D5+B6-C6|=SUM(B$2:B6)|=ROW()-1',
  ]);
  // Those above are as they were, and those below have to be worked out again.
  assert.match(await x.part(sheet), /D3\+B4-C4<\/f><v>10</);
  assert.deepEqual(x.seen.counts, { cells: 6, derived: 3 });
  // The first balance is worked out in another way than the others.
  await refuses(
    added(old, table, row, { after: 2 }),
    /between Data!D3 and a row that its formula/,
    'needs_app',
  );
  for (const after of [1, 6]) await refuses(added(old, table, row, { after }), /is no row of data of/);
  const spoiled = added(old, table, row, {
    after: 4,
    spoil: async (bytes) => {
      const text = await partIn(bytes, sheet);
      assert.ok(text.includes('D5+B6-C6'));
      return withPart(bytes, sheet, text.replace('D5+B6-C6', 'D4+B6-C6'));
    },
  });
  await refuses(spoiled, /did not pass its check/, 'tool_failed');
});

test('rows.csv: a line is written as the last one, with its quotes, marks and line ends', async () => {
  const cases: [old: string, row: AppendRows['rows'][number], next: string][] = [
    ['a,b\n1,x\n2,y\n', { a: n(3), b: 'z' }, 'a,b\n1,x\n2,y\n3,z\n'],
    ['a,b\n1,x\n2,y', { a: n(3), b: 'z' }, 'a,b\n1,x\n2,y\n3,z'],
    [
      '"a";"b"\r\n"x";"1,5"\r\n"y";"2,5"\r\n',
      { a: 'q', b: n('3.5') },
      '"a";"b"\r\n"x";"1,5"\r\n"y";"2,5"\r\n"q";"3,5"\r\n',
    ],
    ['a,b,c\nx,1,p\ny,2,q\n', { a: 'one, two' }, 'a,b,c\nx,1,p\ny,2,q\n"one, two",,\n'],
    [
      'Day,Sum\n2026-01-05,"1,000.00"\n2026-01-06,"2,000.00"\n',
      { Day: { date: '2026-01-07' }, Sum: n(3000) },
      'Day,Sum\n2026-01-05,"1,000.00"\n2026-01-06,"2,000.00"\n2026-01-07,"3,000.00"\n',
    ],
  ];
  for (const [old, row, next] of cases) {
    const [table] = await tablesOfText(old);
    const x = await added(csv(old), table ?? '', [row], { name: 'list.csv' });
    assert.equal(x.bytes.toString('utf8'), next);
  }
  const two = await added(csv('a,b\n1,x\n2,y\n'), 'Sheet1!A1:B3', [{ b: '=1+1' }, { b: 'w' }], {
    ...{ name: 'list.csv', isUntrusted: true },
  });
  assert.equal(two.bytes.toString('utf8'), "a,b\n1,x\n2,y\n,'=1+1\n,w\n");
  assert.deepEqual(two.told.asText, ['Sheet1!B4']);
});
const tablesOfText = async (text: string): Promise<string[]> =>
  (await describe(csv(text), { name: 'list.csv' })).sheets.flatMap((s) => s.tables).map((t) => t.id);

test('rows.refused: what does not fit or cannot be kept stops it with one sentence', async () => {
  const stated = { sheet: 'Data', range: 'A1:D4', headerRows: 1 };
  const add = (book: Buffer, row: AppendRows['rows'][number] = MILK): Promise<Added> =>
    added(book, stated, [row]);
  const plain = oneSheet(goods());
  await refuses(add(plain, { Itm: 'x' }), /no column "Itm"/);
  await refuses(add(plain, { Item: 'x', Value: n(1) }), /worked out by a formula, which goes on/);
  await refuses(add(plain, { Item: 'x', Qty: 'many' }), /holds numbers/);
  await refuses(add(plain, { Item: 'x', Qty: '4' }), /looks like a number/);
  await refuses(add(plain, { Item: null }), /holds nothing/);
  await refuses(add(plain, { Item: '=1+1' }), /is a formula/, 'needs_app');
  const others: [string, Content[][], Parameters<typeof oneSheet>[1], RegExp][] = [
    ['protected', [], { isProtected: true }, /is protected/],
    ['by hand', [], { book: { calc: '<calcPr calcMode="manual"/>' } }, /calculates only by hand/],
    ['merged', [], { merges: ['A4:B4'] }, /merged cells A4:B4/],
    ['across', [['Note'], ['x']], { merges: ['F3:F5'] }, /merged cells F3:F5/],
    ['beside', [['Total', null, null, null, null, 'low']], {}, /torn apart/],
    [
      'notes of pages',
      [['Total']],
      {
        after: '<rowBreaks count="1" manualBreakCount="1"><brk id="6" max="16383" man="1"/></rowBreaks>',
      },
      /torn apart/,
    ],
    ['a list of cells', [['Total']], {}, /fills several cells/],
  ];
  for (const [what, more, o, words] of others) {
    const rows = goods(more);
    if (what === 'beside') rows[3]?.push(null, 'high');
    if (what === 'a list of cells') rows[2]?.push(null, { v: 1, f: 'B2:B4*2', fa: 't="array" ref="F3:F5"' });
    await assert.rejects(
      add(oneSheet(rows, o)),
      (e) => {
        assert.ok(e instanceof DocFault && e.code === 'needs_app', `${what}: ${String(e)}`);
        assert.match(e.message, words, what);
        return true;
      },
      what,
    );
  }
});

test('rows.checked: a writer that does less or more than it says is caught', async () => {
  const old = makeBook({
    sheets: [
      { name: 'Data', rows: goods([['Total', null, null, { v: 15.5, f: 'SUM(D2:D4)' }]]) },
      { name: 'Sums', rows: [[{ v: 15.5, f: 'SUM(Data!D2:D4)' }]] },
    ],
    names: '<definedName name="All">Data!$D$2:$D$4</definedName>',
  });
  const table = { sheet: 'Data', range: 'A1:D4', headerRows: 1 };
  const spoilt = (part: string, from: string | RegExp, to: string): Promise<Added> =>
    added(old, table, [MILK], {
      spoil: async (bytes, { stated }) => {
        const p = await Package.open(bytes);
        const parts: Part[] = [];
        for (const name of p.names) {
          let text = Buffer.concat(await Array.fromAsync(p.stream(name))).toString('latin1');
          if (name === part) {
            const at = typeof from === 'string' ? text.indexOf(from) : text.search(from);
            assert.ok(at >= 0, `${part} holds ${String(from)}`);
            const next = text.replace(from, to);
            // It says of the changed place that it is its own.
            const by = next.length - text.length;
            for (const m of stated?.manifest ?? [])
              if (m.part === part) {
                const [a, b] = m.now;
                Object.assign(m, { now: [a > at ? a + by : a, b > at ? b + by : b] });
              }
            text = next;
          }
          parts.push([name, Buffer.from(text, 'latin1')]);
        }
        return writeZip(parts);
      },
    });
  const [data, sums] = ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml'];
  const cases: [string, string, string | RegExp, string, RegExp][] = [
    ['the total stays short', data, 'SUM(D2:D5)', 'SUM(D2:D4)', /would not read the cells that it should/],
    ['another sheet stays short', sums, 'SUM(Data!D2:D5)', 'SUM(Data!D2:D4)', /would not read the cells/],
    ['the name stays short', 'xl/workbook.xml', '$D$2:$D$5', '$D$2:$D$4', /<definedName>/],
    ['another figure', data, '<v>1.25</v>', '<v>12.5</v>', /does not read back/],
    ['another formula', data, 'B5*C5', 'B5*C4', /has not the formula of its column/],
    ['a hidden row', data, '<row r="5"', '<row r="5" hidden="1"', /no value \(row\)/],
    ['a neighbour', data, '<v>1.5</v>', '<v>9.5</v>', /differs/],
  ];
  for (const [what, part, from, to, words] of cases)
    await refuses(spoilt(part, from, to), words, 'tool_failed').catch((e: unknown) => {
      throw new Error(what, { cause: e });
    });
});

/** A row that fits a table, by what its columns hold. */
async function newRow(bytes: Buffer, i: number, at = 0): Promise<AppendRows['rows'][number]> {
  const table = (await tablesIn(bytes))[at];
  return Object.fromEntries(
    (table?.columns ?? []).flatMap((c) => {
      if (c.formula) return [];
      if (c.type === 'number' || c.type === 'percent') return [[c.name, n(i + 1)]];
      if (c.type === 'date' || c.type === 'datetime') return [[c.name, { date: `2026-03-${10 + i}` }]];
      return [[c.name, c.type === 'bool' ? true : `new ${'x'.repeat(i + 1)}`]];
    }),
  );
}
test('rows.signed: with the order of the owner the copy has the new rows and no part of the digital signature', async (t) => {
  const old = signedBy(PRICES, certificate(t));
  const rows = [{ Item: 'Milk', Price: n(2) }];
  await refuses(added(old, 'Data!A1:B4', rows), /This file is signed/, 'conflict');
  const x = await added(old, 'Data!A1:B4', rows, { onSigned: 'take_out' });
  assert.equal(await x.at('Data', 'B5'), '=SUM(B2:B4)');
  assert.doesNotMatch(textOf(partsOf(x.bytes)), /xmlsignature|digital-signature|\.sigs/);
  assert.deepEqual(x.told.takenOut, ['the file (digital): Ana Example, 2026-03-04']);
  assert.match(x.told.notes.join(), /has to be signed again by Ana Example/);
  // A name in a cell for a signature would have to move with the rows.
  const typed = oneSheet([['Item', 'Price'], ['Tea', 4], [], ['Signature', 'Ana Example']]);
  const typedRows = added(typed, { sheet: 'Data', range: 'A1:B2', headerRows: 1 }, rows, {
    onSigned: 'take_out',
  });
  await refuses(typedRows, /First set a cell with `signed`/, 'needs_app');
});

test('rows.files: in every workbook of the edits rows are added and pass the check, or are refused with a reason', async () => {
  const done: string[] = [];
  const not = new Map<string, string>();
  for (const { file, bytes } of files(false))
    for (const [at, table] of (await tablesIn(bytes)).entries())
      for (const count of [1, 12]) {
        const rows = await Promise.all(Array.from({ length: count }, (_, i) => newRow(bytes, i, at)));
        const label = `${file} ${table.id} ${count}`;
        try {
          const x = await added(bytes, table.id, rows);
          assert.ok(x.seen.counts.cells >= count, label);
          done.push(label);
        } catch (e) {
          assert.ok(e instanceof DocFault, `${label}: ${e instanceof Error ? e.stack : String(e)}`);
          // A signed one waits for the word of the owner (R-548).
          const codes = file === 'signed.xlsx' ? ['conflict'] : ['needs_app', 'invalid_argument'];
          assert.ok(codes.includes(e.code), `${label}: ${e.code} ${e.message}`);
          not.set(label, e.message);
        }
      }
  console.info(
    `${done.length} done, ${not.size} refused:\n${[...not].map(([l, m]) => `  ${l}: ${m}`).join('\n')}`,
  );
  assert.ok(done.length >= 30, `${done.length} done`);
});

test('rows.tool: a bot adds a row, the owner sees each new cell and what is worked out anew, and Undo takes it back', async (t) => {
  const x = await editTools(t);
  x.put('papers/prices.xlsx', PRICES);
  const w = await x.p.atWork();
  const path = x.path('prices.xlsx');
  const append = (more: JsonObject): JsonObject => ({
    changes: [{ op: 'append', table: 'Data!A1:B4', rows: [{ Item: 'Milk', Price: { n: '2' } }], ...more }],
  });
  const answer = made(await x.edit(w, path, append({})));
  const lines = (answer['diff'] as JsonObject[]).map((l) => [l['ref'], l['before'], l['after']]);
  assert.deepEqual(lines, [
    ...[
      ['A4', '', 'Milk'],
      ['B4', '', '2'],
    ],
    ['B5', '=SUM(B2:B3)', '=SUM(B2:B4)'],
  ]);
  const query = { table: 'Data!A1:B5', measures: [{ fn: 'sum', column: 'Price', as: 'all' }] };
  const q = said(await x.call(w, 'sheet', { op: 'query', source: { path }, query }));
  assert.deepEqual(q['rows'], [[{ n: '12' }]]);
  made(await x.call(w, 'sheet', { op: 'undo', editId: answer['editId'] ?? '' }));
  assert.deepEqual(x.bytes('prices.xlsx'), PRICES);
  const [change] = append({})['changes'] as JsonObject[];
  const between = made(await x.edit(w, path, { changes: [{ ...change, after: 2 }] }));
  assert.deepEqual(
    (between['diff'] as JsonObject[]).map((l) => l['ref']),
    ['A3', 'B3', 'B5'],
  );
  made(await x.call(w, 'sheet', { op: 'undo', editId: between['editId'] ?? '' }));

  const refused = async (more: JsonObject, words: RegExp): Promise<void> =>
    refusedWith(await x.edit(w, path, more), 'invalid_argument', words);
  await refused(append({ sheet: 'Data' }), /"append" has table and rows/);
  await refused({ changes: [{ op: 'set', sheet: 'Data' }] }, /"set" has sheet and cells/);
  const both = [...(append({})['changes'] as JsonObject[]), ...DEARER.changes] as JsonObject[];
  await refused({ changes: both }, /an edit of their own/);
  assert.deepEqual(x.bytes('prices.xlsx'), PRICES);
});
