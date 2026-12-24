import { type Content, makeBook } from '../../../daemon/test/fixtures/workbooks/book.ts';
import type { Part } from '../../../daemon/test/fixtures/workbooks/zip.ts';

const DRAW = 'http://schemas.openxmlformats.org/drawingml/2006';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const link = (id: string, type: string, target: string): string =>
  `<Relationships xmlns="${PKG}"><Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/></Relationships>`;

const MONEY = '#,##0.00 "€"';
const money = (cents: number, f?: string): Content => ({
  ...{ v: `#raw:${(cents / 100).toFixed(2)}`, z: MONEY },
  ...(f === undefined ? {} : { f }),
});
const text = (cents: number): string => (cents / 100).toFixed(2).replace(/\.?0+$/, '');

export const HIDDEN = 14;
/** What stands in the file for the whole, from before the last orders were typed. */
export const STALE = '1234.56';

/**
 * The workbook of S13: invented orders with hidden rows, a subtotal and an old total, and a price list with a chart and
 * a pivot table. `more`: parts beside them, such as a macro.
 */
export function ordersBook(more: Part[] = []): { bytes: Buffer; north: string } {
  const orders = Array.from({ length: 40 }, (_, i) => ({
    region: i < 24 ? 'North' : 'South',
    month: i % 3 === 0 ? 'February' : 'March',
    cents: 1_010 + ((i * 7_919) % 9_000),
  }));
  const of = (rows: typeof orders): number => rows.reduce((n, o) => n + o.cents, 0);
  const rows = orders.map((o): Content[] => [o.region, o.month, money(o.cents)]);
  const north = orders.filter((o) => o.region === 'North');
  const sheet: Content[][] = [
    ['Region', 'Month', 'Amount'],
    ...rows.slice(0, 24),
    ['Subtotal North', null, money(of(north), 'SUM(C2:C25)')],
    ...rows.slice(24),
    ['Total', null, { v: Number(STALE), f: 'SUM(C2:C25,C27:C42)', z: MONEY }],
  ];
  const prices: Content[][] = [
    ['Item', 'Price'],
    ...(
      [
        ['Blue lamp', 1_100],
        ['Green lamp', 850],
        ['Red lamp', 990],
      ] as const
    ).map(([name, cents]) => [name, money(cents)]),
  ];
  const chart = `<c:chartSpace xmlns:c="${DRAW}/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>Prices!$B$2:$B$4</c:f></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
  const bytes = makeBook({
    sheets: [
      { name: 'Orders', rows: sheet, hiddenRows: Array.from({ length: HIDDEN }, (_, i) => i + 5) },
      { name: 'Prices', rows: prices, after: '<drawing r:id="d1"/>' },
      { name: 'Summary', rows: [['Item', 'Sum of Price'], ...prices.slice(1)] },
    ],
    parts: [
      ['xl/worksheets/_rels/sheet2.xml.rels', link('d1', 'drawing', '../drawings/drawing1.xml')],
      ['xl/drawings/drawing1.xml', `<wsDr xmlns="${DRAW}/spreadsheetDrawing"/>`],
      ['xl/drawings/_rels/drawing1.xml.rels', link('c1', 'chart', '../charts/chart1.xml')],
      ['xl/charts/chart1.xml', chart],
      ['xl/worksheets/_rels/sheet3.xml.rels', link('p1', 'pivotTable', '../pivotTables/pivotTable1.xml')],
      [
        'xl/pivotTables/pivotTable1.xml',
        `<pivotTableDefinition xmlns="${MAIN}" name="Prices of lamps" cacheId="1"><location ref="A1:B4" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/></pivotTableDefinition>`,
      ],
      [
        'xl/pivotTables/_rels/pivotTable1.xml.rels',
        link('p1', 'pivotCacheDefinition', '../pivotCache/pivotCacheDefinition1.xml'),
      ],
      [
        'xl/pivotCache/pivotCacheDefinition1.xml',
        `<pivotCacheDefinition xmlns="${MAIN}"><cacheSource type="worksheet"><worksheetSource ref="A1:B4" sheet="Prices"/></cacheSource></pivotCacheDefinition>`,
      ],
      ...more,
    ],
  });
  return { bytes, north: text(of(north.filter((o) => o.month === 'March'))) };
}
