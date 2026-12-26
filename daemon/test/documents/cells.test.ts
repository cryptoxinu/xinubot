import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sample } from '../../src/documents/query/look.ts';
import { type Content, bookParts, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { writeZip } from '../fixtures/workbooks/zip.ts';
import { ask, describe, openBook, refuses, tablesIn } from './support/books.ts';

const EURO = '#,##0.00 [$€-407]';
const cellsOf = async (bytes: Buffer, table: string, count = 20) =>
  (await sample(await openBook(bytes), { table, count })).rows;

test('types.cells: values, formats and formulas of a sheet, as three kinds of programs write it', async () => {
  const rows: Content[][] = [
    ['Name', 'Day', 'Price', 'Share', 'Paid', 'Total'],
    [
      'Lämp & <Co>',
      { v: 46000, z: 'dd.mm.yyyy' },
      { v: 1234.5, z: EURO },
      { v: 0.125, z: '0.0%' },
      true,
      { f: 'C2*2', v: 2469 },
    ],
    [
      'Desk',
      { v: 46000.75, z: 'dd.mm.yyyy hh:mm' },
      { v: 19, z: EURO },
      { v: 1, z: '0.0%' },
      false,
      { f: 'C3*2', v: 38 },
    ],
  ];
  for (const style of ['excel', 'prefixed', 'bare'] as const) {
    const bytes = oneSheet(rows, { book: { style } });
    const [t] = await tablesIn(bytes);
    assert.deepEqual(
      t?.columns.map((c) => [c.name, c.type, c.unit, c.formula]),
      [
        ['Name', 'text', undefined, false],
        ['Day', 'datetime', undefined, false],
        ['Price', 'number', 'EUR', false],
        ['Share', 'percent', undefined, false],
        ['Paid', 'bool', undefined, false],
        ['Total', 'number', undefined, true],
      ],
      style,
    );
    const [first] = await cellsOf(bytes, 'Data!A1:F3');
    assert.deepEqual(first, [
      { ref: 'A2', value: 'Lämp & <Co>', shown: 'Lämp & <Co>', status: 'ok' },
      { ref: 'B2', value: { date: '2025-12-09' }, shown: '09.12.2025', status: 'ok' },
      { ref: 'C2', value: { n: '1234.5' }, shown: '1,234.50 €', status: 'ok' },
      { ref: 'D2', value: { n: '0.125' }, shown: '12.5%', status: 'ok' },
      { ref: 'E2', value: true, shown: 'true', status: 'ok' },
      { ref: 'F2', value: { n: '2469' }, shown: '2469', formula: '=C2*2', status: 'cached' },
    ]);
  }
});

test('types.cells: the same day in both date systems, a day written as text of ISO, and a time of day', async () => {
  const day = (v: number, date1904: boolean) =>
    oneSheet(
      [
        ['K', 'Day'],
        ['a', { v, z: 'd/m/yyyy' }],
      ],
      { book: { date1904 } },
    );
  for (const bytes of [day(46000, false), day(44538, true)]) {
    const [[, cell] = []] = await cellsOf(bytes, 'Data!A1:B2');
    assert.deepEqual([cell?.value, cell?.shown], [{ date: '2025-12-09' }, '9/12/2025']);
  }
  const iso = oneSheet([
    ['K', 'Day', 'Hours'],
    ['a', { v: '2025-12-09T00:00:00', t: 'd' }, { v: 0.5, z: '[h]:mm' }],
  ]);
  const [t] = await tablesIn(iso);
  assert.deepEqual(
    [t?.columns[1]?.type, t?.columns[2]?.type, t?.columns[2]?.unit],
    ['date', 'number', 'days'],
  );
});

test('types.cells: digits are those of the file: 18 of them, a zero in front, the noise of a binary fraction', async () => {
  const bytes = oneSheet([
    ['Card', 'Zip', 'X', 'Big'],
    ['#raw:123456789012345678', '01067', '#raw:1.1000000000000001', '#raw:1.5E+20'],
    ['#raw:123456789012345679', '04109', '#raw:0.30000000000000004', '#raw:2E-3'],
  ]);
  const [t] = await tablesIn(bytes);
  assert.deepEqual(
    t?.columns.map((c) => [c.type, c.note]),
    [
      ['text', 'long_digits'],
      ['text', 'leading_zeros'],
      ['number', undefined],
      ['number', undefined],
    ],
  );
  const [row] = await cellsOf(bytes, 'Data!A1:D3');
  assert.deepEqual(
    row?.map((c) => c.value),
    ['123456789012345678', '01067', { n: '1.1' }, { n: '150000000000000000000' }],
  );
  await refuses(
    ask(bytes, { table: 'Data!A1:D3', measures: [{ fn: 'sum', column: 'Zip', as: 's' }] }),
    /marks and not amounts/,
  );
});

test('query.status: a stored sum that is wrong is told as such and shown as it is stored, also through other sheets and sums', async () => {
  const bytes = makeBook({
    sheets: [
      {
        name: 'Budget',
        rows: [
          ['Part', 'Q1', 'Q2', 'Year'],
          ['Rent', 100, 100, { f: 'SUM(B2:C2)', v: 200, fa: 't="shared" ref="D2:D4" si="0"' }],
          ['Food', 70, 40, { f: '', v: 100, fa: 't="shared" si="0"' }],
          ['Fun', 5, 6, { f: '', v: 11, fa: 't="shared" si="0"' }],
          ['Total', { f: 'SUM(B2:B4)', v: 175 }, { f: 'SUM(C2:C4)', v: 146 }, { f: 'SUM(D2:D4)', v: 311 }],
        ],
      },
      {
        name: 'Sum up',
        rows: [
          ['What', 'Value'],
          ['Year', { f: 'SUM(Budget!D2:D4)', v: 311 }],
          ['Mean', { f: "AVERAGE('Budget'!B:B)", v: 87.5 }],
        ],
      },
    ],
  });
  const map = await describe(bytes);
  assert.deepEqual(
    map.sheets.map((s) => s.notOk),
    [2, 1],
  );
  assert.match(
    map.warnings.join(),
    /Budget: the stored result of 2 sums is not what their cells add up to: D3, D5/,
  );
  const rows = await cellsOf(bytes, 'Budget!A1:D5');
  const year = rows.map((r) => r[3]);
  assert.deepEqual(
    year.map((c) => [c?.formula, c?.value, c?.status]),
    [
      ['=SUM(B2:C2)', { n: '200' }, 'cached'],
      ['=SUM(B3:C3)', { n: '100' }, 'differs'],
      ['=SUM(B4:C4)', { n: '11' }, 'cached'],
      ['=SUM(D2:D4)', { n: '311' }, 'differs'],
    ],
  );
  assert.doesNotMatch(JSON.stringify([rows, map.warnings]), /321|110/, 'no number of our own stands for it');
  const [other] = await cellsOf(bytes, "'Sum up'!A1:B3");
  assert.deepEqual([other?.[1]?.value, other?.[1]?.status], [{ n: '311' }, 'differs']);
});

test('query.status: a sum over whole columns or rows that is filled to the side is moved with its place, or not checked', async () => {
  const filled = (f: string, stored: [number, number, number]): Buffer =>
    makeBook({
      sheets: [
        {
          name: 'In',
          rows: [
            ['A', 'B', 'C'],
            [1, 10, 100],
            [2, 20, 200],
          ],
        },
        {
          name: 'Out',
          rows: [
            ['X', 'Y', 'Z'],
            [
              { f, v: stored[0], fa: 't="shared" ref="A2:C2" si="0"' },
              { f: '', v: stored[1], fa: 't="shared" si="0"' },
              { f: '', v: stored[2], fa: 't="shared" si="0"' },
            ],
          ],
        },
      ],
    });
  for (const f of ['SUM(In!A:A)', 'SUM(In!A1:A9)', 'SUM(In!A2,In!A3)']) {
    const bytes = filled(f, [3, 30, 300]);
    const [row] = await cellsOf(bytes, 'Out!A1:C2');
    assert.deepEqual(
      row?.map((c) => [c.value, c.status]),
      [3, 30, 300].map((n) => [{ n: String(n) }, 'cached']),
      f,
    );
    assert.equal((await describe(bytes)).exact, true, f);
    // One that is wrong is still found, and shown as it stands in the file.
    const [wrong] = await cellsOf(filled(f, [3, 31, 300]), 'Out!A1:C2');
    assert.deepEqual([wrong?.[1]?.value, wrong?.[1]?.status], [{ n: '31' }, 'differs'], f);
  }
  // Whole rows, in the sheet itself.
  const down = oneSheet([
    ['K', 'V', 'W', 'Sum'],
    ['a', 1, 2, { f: 'SUM(B2:C2)', v: 3 }],
  ]);
  assert.equal((await describe(down)).exact, true);
  // A reference that is not understood in a formula that is only shared: nobody says that the value is wrong.
  const [odd] = await cellsOf(filled('SUM(In!A2:INDEX(In!A:A,3))', [3, 30, 300]), 'Out!A1:C2');
  assert.deepEqual(
    odd?.map((c) => c.status),
    ['cached', 'cached', 'cached'],
  );
});

test('query.status: no value, an error and a workbook that calculates by hand are told apart', async () => {
  const rows: Content[][] = [
    ['K', 'V'],
    ['a', { f: 'X1' }],
    ['b', { f: '1/0', v: '#DIV/0!', t: 'e' }],
    ['c', { f: 'X2', v: 3 }],
    ['d', { f: 'IF(1,"")', v: '' }],
  ];
  const status = async (bytes: Buffer) =>
    (await cellsOf(bytes, 'Data!A1:B5')).map((r) => [r[1]?.status, r[1]?.value]);
  assert.deepEqual(await status(oneSheet(rows)), [
    ['no_value', null],
    ['error', null],
    ['cached', { n: '3' }],
    ['cached', null],
  ]);
  for (const calc of [
    ...['<calcPr calcMode="manual"/>', '<calcPr fullCalcOnLoad="1"/>'],
    ...['<calcPr calcCompleted="0"/>', '<calcPr forceFullCalc="1"/>'],
  ])
    assert.deepEqual((await status(oneSheet(rows, { book: { calc } })))[2], ['unverified', { n: '3' }]);
  assert.equal(
    (await describe(oneSheet(rows, { book: { calc: '<calcPr calcMode="manual"/>' } }))).file.calc,
    'manual',
  );
});

test('open.limits: a workbook that is damaged or of another kind is refused with what helps', async () => {
  const parts = bookParts({
    sheets: [
      {
        name: 'Data',
        rows: [
          ['A', 'B'],
          ['x', 1],
        ],
      },
    ],
  });
  const change = (part: string, from: string | RegExp, to: string): Buffer => {
    const all = parts.map(([n, c]) => [n, n === part ? String(c).replace(from, to) : c] as const);
    assert.notDeepEqual(all, parts);
    return writeZip(all);
  };
  const sheet = 'xl/worksheets/sheet1.xml';
  await refuses(describe(change(sheet, 'r="B2"', 'r="A2"')), /occurs twice/, 'invalid_file');
  await refuses(describe(change(sheet, 'r="B2"', 'r="B9"')), /outside its row/, 'invalid_file');
  await refuses(describe(change(sheet, '<v>2</v>', '<v>99</v>')), /text that is not there/, 'invalid_file');
  await refuses(describe(change(sheet, 'r="2"', 'r="2000000"')), /outside/, 'invalid_file');
  await refuses(describe(change('xl/workbook.xml', /workbook/g, 'thing')), /no workbook/, 'invalid_file');
  await refuses(
    describe(
      change(
        sheet,
        '<sheetData>',
        `<sheetData>${'<row r="1"><c r="A1" t="inlineStr"><is><t>'}${Array.from({ length: 200_000 }, (_, i) => i).join()}</t></is></c></row>`,
      ),
    ),
    /longer than 1 MB/,
    'too_large',
  );
  const old = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600)]);
  await refuses(describe(old), /old Office kind.*saved as \.xlsx/, 'unsupported');
  await refuses(
    describe(Buffer.concat([old, Buffer.from('EncryptedPackage', 'utf16le')])),
    /password/,
    'unsupported',
  );
});

/** What is said of each cell below the names of a range, row by row. */
const statusIn = async (bytes: Buffer, range: string): Promise<string[][]> =>
  (
    await sample(await openBook(bytes), { table: { sheet: 'Data', range, headerRows: 1 }, count: 20 })
  ).rows.map((row) => row.map((c) => c.status));

test('query.status: a sum of sums reads each cell once, also when one further down begins in the same row', async () => {
  const stored = (b3: number, a4: number): Buffer =>
    oneSheet([
      ['A', 'B'],
      [1, { f: 'SUM(A2:A2)', v: 1 }],
      [2, { f: 'SUM(A2:A4)', v: b3 }],
      [{ f: 'SUM(A2:A3)', v: a4 }],
    ]);
  const said = async (bytes: Buffer): Promise<(string | undefined)[]> => {
    const rows = await statusIn(bytes, 'A1:B4');
    return [rows[1]?.[1], rows[2]?.[0]];
  };
  assert.deepEqual(await said(stored(6, 3)), ['cached', 'cached']);
  assert.deepEqual(await said(stored(10, 5)), ['differs', 'differs']);
});

test('query.status: the least and the largest are one of the cells, so the size of the others allows them nothing', async () => {
  const last = async (one: number, other: number, f: string, v: number): Promise<string | undefined> =>
    (
      await statusIn(
        oneSheet([
          ['K', 'V'],
          ['a', one],
          ['b', other],
          ['c', { f, v }],
        ]),
        'A1:B4',
      )
    )[2]?.[1];
  assert.equal(await last(1, 1e14, 'MIN(B2:B3)', 1.1), 'differs');
  assert.equal(await last(1, 1e14, 'MIN(B2:B3)', 1), 'cached');
  assert.equal(await last(-1, -1e14, 'MAX(B2:B3)', -1.1), 'differs');
  assert.equal(await last(-1, -1e14, 'MAX(B2:B3)', -1), 'cached');
  assert.equal(await last(0.3, 1e14, 'MIN(B2:B3)', 0.1 + 0.2), 'cached', 'the noise of a binary fraction');
});

test('query.status: a whole number of 16 digits is counted, and no other sum over it is judged', async () => {
  const last = async (long: Content, f: string, v: number): Promise<string | undefined> =>
    (
      await statusIn(
        oneSheet([
          ['K', 'V'],
          ['a', long],
          ['b', 1],
          ['c', { f, v }],
        ]),
        'A1:B4',
      )
    )[2]?.[1];
  const number = '#raw:1000000000000000';
  assert.equal(await last(number, 'COUNT(B2:B3)', 2), 'cached');
  assert.equal(await last(number, 'COUNT(B2:B3)', 1), 'differs');
  for (const fn of ['SUM', 'MIN', 'MAX', 'AVERAGE'])
    assert.equal(await last(number, `${fn}(B2:B3)`, 5), 'cached', fn);
  assert.equal(await last('1000000000000000', 'COUNT(B2:B3)', 1), 'cached', 'the same signs as a text');
  assert.equal(await last('1000000000000000', 'COUNT(B2:B3)', 2), 'differs');
});

test('query.status: a narrow question finds the old total that a wide one finds, through cells beside its range', async () => {
  const bytes = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: [
          ['Sum', null, 'Part'],
          [{ f: 'SUM(C2:C2)', v: 5 }, null, { f: 'SUM(Source!A1:A2)', v: 5 }],
        ],
      },
      { name: 'Source', rows: [[3], [4]] },
    ],
  });
  assert.deepEqual(await statusIn(bytes, 'A1:A2'), [['differs']]);
  assert.deepEqual((await statusIn(bytes, 'A1:C2'))[0]?.[0], 'differs');
});

test('query.status: a sum over a sheet that cannot be opened is told as not worked out, one over another file is not', async () => {
  const over = async (f: string) =>
    ask(
      oneSheet([
        ['K', 'V'],
        ['a', { f, v: 5 }],
        ['b', 7],
      ]),
      {
        table: 'Data!A1:B3',
        measures: [{ fn: 'sum', column: 'V', as: 's' }],
      },
    );
  const gone = await over('SUM(Gone!A1:A2)');
  assert.deepEqual([gone.rows, gone.exact], [[[{ n: '12' }]], false]);
  assert.match(
    gone.notes.join(),
    /1 sum of cells on a sheet that could not be opened was not worked out again/,
  );
  assert.equal((await over("SUM('[1]Other'!A1:A2)")).exact, true);
});
