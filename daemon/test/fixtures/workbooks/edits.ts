// Makes the workbooks of spike E20 from invented data, one feature a file. The same call gives the same bytes.
//
//   node edits.ts <folder>      writes the files and `cases.json`: the edits, and what each may change
//
// What an edit derives is stated here by hand and by plain arithmetic, never by a candidate.
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeZip } from './zip.ts';

export type Value = null | string | boolean | { n: string } | { date: string };
export interface Edit {
  sheet: string;
  ref: string;
  value: Value;
}
export interface Case {
  file: string;
  edit: string;
  changes: Edit[];
  /** Every formula cell whose value depends on a named cell, with the value it has after the edit. */
  derived: Record<string, number | string | boolean>;
  /** Set when L45 rule 15 or 17 asks for a refusal, with the reason. */
  refuse?: string;
  group: 'feature' | 'fixed' | 'refusal' | 'extra' | 'big';
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const XM = 'http://schemas.microsoft.com/office/excel/2006/main';
const X15 = 'http://schemas.microsoft.com/office/spreadsheetml/2010/11/main';
const DRAW = 'http://schemas.openxmlformats.org/drawingml/2006';
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Link {
  type: string;
  target: string;
  external?: boolean;
}
interface Sheet {
  name: string;
  rows: string[];
  dimension: string;
  /** Children of the worksheet before and after the cells, in the order of the schema. */
  before?: string;
  after?: string;
  links?: Link[];
  attributes?: string;
}
interface Book {
  sheets: Sheet[];
  strings: string[];
  names?: string;
  date1904?: boolean;
  calcPr?: string;
  /** Children of the workbook after calcPr. */
  tail?: string;
  /** Children of the workbook between sheets and names. */
  external?: string;
  links?: Link[];
  parts?: [string, string | Buffer, string?][];
  defaults?: [string, string][];
  main?: string;
  dxfs?: string;
  chain?: string[];
  rootLinks?: Link[];
}

const rels = (links: readonly Link[]) =>
  `${HEAD}<Relationships xmlns="${PKG}/relationships">${links
    .map(
      (l, i) =>
        `<Relationship Id="rId${i + 1}" Type="${l.type.startsWith('http') ? l.type : `${REL}/${l.type}`}" Target="${l.target}"${l.external === true ? ' TargetMode="External"' : ''}/>`,
    )
    .join('')}</Relationships>`;

// Styles: 0 general, 1 bold, 2 two decimals, 3 date, 4 percent, 5 unlocked
const styles = (dxfs = '<dxfs count="0"/>') =>
  `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${dxfs}<tableStyles count="0" defaultTableStyle="TableStyleMedium2"/></styleSheet>`;

function build(book: Book): Buffer {
  const main = book.main ?? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
  const sheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
  const links: Link[] = [
    ...book.sheets.map((_, i) => ({ type: 'worksheet', target: `worksheets/sheet${i + 1}.xml` })),
    { type: 'styles', target: 'styles.xml' },
    { type: 'sharedStrings', target: 'sharedStrings.xml' },
    ...(book.chain === undefined ? [] : [{ type: 'calcChain', target: 'calcChain.xml' }]),
    ...(book.links ?? []),
  ];
  const overrides: [string, string][] = [
    ['xl/workbook.xml', main],
    ...book.sheets.map((_, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetType]),
    ['xl/styles.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'],
    ['xl/sharedStrings.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml'],
    ...(book.chain === undefined
      ? []
      : ([
          ['xl/calcChain.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml'],
        ] as [string, string][])),
    ...(book.parts ?? []).flatMap(([name, , type]): [string, string][] =>
      type === undefined ? [] : [[name, type]],
    ),
  ];
  const parts: [string, string | Buffer][] = [
    [
      '[Content_Types].xml',
      `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${(book.defaults ?? []).map(([e, t]) => `<Default Extension="${e}" ContentType="${t}"/>`).join('')}${overrides.map(([p, t]) => `<Override PartName="/${p}" ContentType="${t}"/>`).join('')}</Types>`,
    ],
    ['_rels/.rels', rels([{ type: 'officeDocument', target: 'xl/workbook.xml' }, ...(book.rootLinks ?? [])])],
    [
      'xl/workbook.xml',
      `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><workbookPr${book.date1904 === true ? ' date1904="1"' : ''}/><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="16000" windowHeight="9000"/></bookViews><sheets>${book.sheets
        .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join(
          '',
        )}</sheets>${book.external ?? ''}${book.names === undefined ? '' : `<definedNames>${book.names}</definedNames>`}${book.calcPr ?? '<calcPr calcId="191029"/>'}${book.tail ?? ''}</workbook>`,
    ],
    ['xl/_rels/workbook.xml.rels', rels(links)],
  ];
  for (const [i, s] of book.sheets.entries()) {
    parts.push([
      `xl/worksheets/sheet${i + 1}.xml`,
      `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${REL}"${s.attributes ?? ''}><dimension ref="${s.dimension}"/>${s.before ?? '<sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>'}<sheetData>${s.rows.join('')}</sheetData>${s.after ?? ''}</worksheet>`,
    ]);
    if (s.links !== undefined) parts.push([`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, rels(s.links)]);
  }
  parts.push(['xl/styles.xml', styles(book.dxfs)]);
  parts.push([
    'xl/sharedStrings.xml',
    `${HEAD}<sst xmlns="${MAIN}" uniqueCount="${book.strings.length}">${book.strings.map((s) => (s.startsWith('<') ? `<si>${s}</si>` : `<si><t xml:space="preserve">${esc(s)}</t></si>`)).join('')}</sst>`,
  ]);
  if (book.chain !== undefined) {
    parts.push([
      'xl/calcChain.xml',
      `${HEAD}<calcChain xmlns="${MAIN}">${book.chain.map((c) => `<c r="${c.split('!')[1]}" i="${c.split('!')[0]}"/>`).join('')}</calcChain>`,
    ]);
  }
  for (const [name, content] of book.parts ?? []) parts.push([name, content]);
  return writeZip(parts);
}

// ---------------------------------------------------------------- the invented sales sheet that most files hold

const ITEMS = ['Lamp', 'Chair', 'Desk', 'Lamp', 'Shelf', 'Rug', 'Lamp', 'Vase', 'Clock', 'Stool'];
const QTY = [4, 2, 1, 10, 3, 6, 5, 8, 7, 9];
const PRICE = [19.5, 80, 240, 21.25, 64, 45.5, 18.75, 12, 33, 27.5];
const NOTE = 'checked & <ready>';

type Cells = Record<string, number | string>;
/** The values of the formulas of the sales sheet, worked out in plain arithmetic. */
function sales(qty: readonly number[], items: readonly string[]): Cells {
  const amounts = qty.map((q, i) => q * PRICE[i]!);
  const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
  return {
    ...Object.fromEntries(amounts.map((a, i) => [`Data!D${i + 2}`, a])),
    'Data!B13': sum(qty),
    'Data!D13': sum(amounts),
    'Data!E13': items.filter((x) => x === 'Lamp').length,
    'Summary!B1': sum(amounts),
    'Summary!B2': sum(qty) / qty.length,
    'Summary!B3': 6,
  };
}
const BEFORE = sales(QTY, ITEMS);
const num = (r: string, v: number | string, s = 0) => `<c r="${r}"${s ? ` s="${s}"` : ''}><v>${v}</v></c>`;
const str = (r: string, i: number, s = 0) => `<c r="${r}"${s ? ` s="${s}"` : ''} t="s"><v>${i}</v></c>`;
const fml = (r: string, f: string, v: number | string | boolean, s = 0, attributes = '') => {
  const t = typeof v === 'string' ? ' t="str"' : typeof v === 'boolean' ? ' t="b"' : '';
  return `<c r="${r}"${s ? ` s="${s}"` : ''}${t}><f${attributes}>${esc(f)}</f><v>${typeof v === 'string' ? esc(v) : Number(v)}</v></c>`;
};

const STRINGS = [
  'Item',
  'Qty',
  'Price',
  'Amount',
  'Note',
  ...new Set(ITEMS),
  NOTE,
  'Total',
  'Sum',
  'Average',
  'Constant',
];
const at = (s: string) => STRINGS.indexOf(s);

function salesBook(): Book {
  const rows = [
    `<row r="1" spans="1:5">${['Item', 'Qty', 'Price', 'Amount', 'Note'].map((h, i) => str(`${'ABCDE'[i]}1`, at(h), 1)).join('')}</row>`,
    ...ITEMS.map((item, i) => {
      const r = i + 2;
      return `<row r="${r}" spans="1:5">${str(`A${r}`, at(item))}${num(`B${r}`, QTY[i]!)}${num(`C${r}`, PRICE[i]!, 2)}${fml(`D${r}`, `B${r}*C${r}`, BEFORE[`Data!D${r}`]!, 2)}${str(`E${r}`, at(NOTE))}</row>`;
    }),
    `<row r="13" spans="1:5">${str('A13', at('Total'), 1)}${fml('B13', 'SUM(B2:B11)', BEFORE['Data!B13']!)}${fml('D13', 'SUM(D2:D11)', BEFORE['Data!D13']!, 2)}${fml('E13', 'COUNTIF(A2:A11,"Lamp")', BEFORE['Data!E13']!)}</row>`,
  ];
  const summary = [
    `<row r="1" spans="1:2">${str('A1', at('Sum'))}${fml('B1', 'Data!D13', BEFORE['Summary!B1']!, 2)}</row>`,
    `<row r="2" spans="1:2">${str('A2', at('Average'))}${fml('B2', 'AVERAGE(Data!B2:B11)', BEFORE['Summary!B2']!, 2)}</row>`,
    `<row r="3" spans="1:2">${str('A3', at('Constant'))}${fml('B3', '2*3', 6)}</row>`,
  ];
  return {
    sheets: [
      { name: 'Data', rows, dimension: 'A1:E13' },
      { name: 'Summary', rows: summary, dimension: 'A1:B3' },
    ],
    strings: [...STRINGS],
    chain: [...ITEMS.map((_, i) => `1!D${i + 2}`), '1!B13', '1!D13', '1!E13', '2!B1', '2!B2', '2!B3'],
  };
}

const NUMBER: Edit = { sheet: 'Data', ref: 'B3', value: { n: '7.5' } };
const TEXT: Edit = { sheet: 'Data', ref: 'A5', value: ' Tisch „Ö" & <2> ' };
const afterNumber = sales(QTY.with(1, 7.5), ITEMS);
const afterText = sales(QTY, ITEMS.with(3, 'x'));
const NUMBER_DERIVED = Object.fromEntries(
  ['Data!D3', 'Data!B13', 'Data!D13', 'Summary!B1', 'Summary!B2'].map((k) => [k, afterNumber[k]!]),
);
const TEXT_DERIVED = { 'Data!E13': afterText['Data!E13']! };

// ---------------------------------------------------------------- one feature a file

function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8);
    out.writeUInt32BE(data.length, 0);
    out.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([out.subarray(0, 4), body, out.subarray(4)]);
  };
  const header = Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0]);
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(24, 0x5a)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 8 }, () => line)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const anchor = (body: string) =>
  `<xdr:twoCellAnchor><xdr:from><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>${body}<xdr:clientData/></xdr:twoCellAnchor>`;
const drawing = (body: string) =>
  `${HEAD}<xdr:wsDr xmlns:xdr="${DRAW}/spreadsheetDrawing" xmlns:a="${DRAW}/main" xmlns:r="${REL}">${anchor(body)}</xdr:wsDr>`;
const DRAWING_TYPE = 'application/vnd.openxmlformats-officedocument.drawing+xml';
const frame = `<a:off x="0" y="0"/><a:ext cx="0" cy="0"/>`;

function chart(b: Book): void {
  const cache = ITEMS.map((_, i) => `<c:pt idx="${i}"><c:v>${BEFORE[`Data!D${i + 2}`]}</c:v></c:pt>`).join(
    '',
  );
  const labels = ITEMS.map((x, i) => `<c:pt idx="${i}"><c:v>${x}</c:v></c:pt>`).join('');
  b.sheets[0]!.after = '<drawing r:id="rId1"/>';
  b.sheets[0]!.links = [{ type: 'drawing', target: '../drawings/drawing1.xml' }];
  (b.parts ??= []).push(
    [
      'xl/drawings/drawing1.xml',
      drawing(
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm>${frame}</xdr:xfrm><a:graphic><a:graphicData uri="${DRAW}/chart"><c:chart xmlns:c="${DRAW}/chart" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame>`,
      ),
      DRAWING_TYPE,
    ],
    ['xl/drawings/_rels/drawing1.xml.rels', rels([{ type: 'chart', target: '../charts/chart1.xml' }])],
    [
      'xl/charts/chart1.xml',
      `${HEAD}<c:chartSpace xmlns:c="${DRAW}/chart" xmlns:a="${DRAW}/main" xmlns:r="${REL}"><c:chart><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:cat><c:strRef><c:f>Data!$A$2:$A$11</c:f><c:strCache><c:ptCount val="10"/>${labels}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$D$2:$D$11</c:f><c:numCache><c:formatCode>0.00</c:formatCode><c:ptCount val="10"/>${cache}</c:numCache></c:numRef></c:val></c:ser><c:axId val="111"/><c:axId val="112"/></c:barChart><c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="112"/></c:catAx><c:valAx><c:axId val="112"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:crossAx val="111"/></c:valAx></c:plotArea><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`,
      'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
    ],
  );
}

const DISTINCT = [...new Set(ITEMS)];
function pivot(b: Book): void {
  const spread = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const totals = DISTINCT.map((d) => QTY.filter((_, i) => ITEMS[i] === d).reduce((x, y) => x + y, 0));
  const s = (t: string) => {
    if (!b.strings.includes(t)) b.strings.push(t);
    return b.strings.indexOf(t);
  };
  const order = [...DISTINCT.keys()].sort((x, y) => DISTINCT[x]!.localeCompare(DISTINCT[y]!));
  b.sheets.push({
    name: 'Pivot',
    dimension: `A3:B${DISTINCT.length + 4}`,
    rows: [
      `<row r="3">${str('A3', s('Row Labels'))}${str('B3', s('Sum of Qty'))}</row>`,
      ...order.map(
        (d, i) =>
          `<row r="${i + 4}">${str(`A${i + 4}`, s(DISTINCT[d]!))}${num(`B${i + 4}`, totals[d]!)}</row>`,
      ),
      `<row r="${DISTINCT.length + 4}">${str(`A${DISTINCT.length + 4}`, s('Grand Total'))}${num(`B${DISTINCT.length + 4}`, 55)}</row>`,
    ],
    links: [{ type: 'pivotTable', target: '../pivotTables/pivotTable1.xml' }],
  });
  const n = b.sheets.length + 4; // sheets, styles, strings, calcChain, then this
  b.links = [{ type: 'pivotCacheDefinition', target: 'pivotCache/pivotCacheDefinition1.xml' }];
  b.tail = `<pivotCaches><pivotCache cacheId="1" r:id="rId${n}"/></pivotCaches>`;
  (b.parts ??= []).push(
    [
      'xl/pivotTables/pivotTable1.xml',
      `${HEAD}<pivotTableDefinition xmlns="${MAIN}" name="PivotTable1" cacheId="1" applyNumberFormats="0" applyBorderFormats="0" applyFontFormats="0" applyPatternFormats="0" applyAlignmentFormats="0" applyWidthHeightFormats="1" dataCaption="Values" updatedVersion="6" minRefreshableVersion="3" createdVersion="6" indent="0" outline="1" outlineData="1"><location ref="A3:B${DISTINCT.length + 4}" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/><pivotFields count="3"><pivotField axis="axisRow" showAll="0"><items count="${DISTINCT.length + 1}">${order.map((x) => `<item x="${x}"/>`).join('')}<item t="default"/></items></pivotField><pivotField dataField="1" showAll="0"/><pivotField showAll="0"/></pivotFields><rowFields count="1"><field x="0"/></rowFields><rowItems count="${DISTINCT.length + 1}"><i><x/></i>${order
        .slice(1)
        .map((_, i) => `<i><x v="${i + 1}"/></i>`)
        .join(
          '',
        )}<i t="grand"><x/></i></rowItems><colItems count="1"><i/></colItems><dataFields count="1"><dataField name="Sum of Qty" fld="1" baseField="0" baseItem="0"/></dataFields><pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/></pivotTableDefinition>`,
      `${spread}.pivotTable+xml`,
    ],
    [
      'xl/pivotTables/_rels/pivotTable1.xml.rels',
      rels([{ type: 'pivotCacheDefinition', target: '../pivotCache/pivotCacheDefinition1.xml' }]),
    ],
    [
      'xl/pivotCache/pivotCacheDefinition1.xml',
      `${HEAD}<pivotCacheDefinition xmlns="${MAIN}" xmlns:r="${REL}" r:id="rId1" refreshedBy="E20" refreshedDate="45000" createdVersion="6" refreshedVersion="6" minRefreshableVersion="3" recordCount="10"><cacheSource type="worksheet"><worksheetSource ref="A1:C11" sheet="Data"/></cacheSource><cacheFields count="3"><cacheField name="Item" numFmtId="0"><sharedItems count="${DISTINCT.length}">${DISTINCT.map((d) => `<s v="${d}"/>`).join('')}</sharedItems></cacheField><cacheField name="Qty" numFmtId="0"><sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" containsInteger="1" minValue="1" maxValue="10"/></cacheField><cacheField name="Price" numFmtId="2"><sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" minValue="12" maxValue="240"/></cacheField></cacheFields></pivotCacheDefinition>`,
      `${spread}.pivotCacheDefinition+xml`,
    ],
    [
      'xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels',
      rels([{ type: 'pivotCacheRecords', target: 'pivotCacheRecords1.xml' }]),
    ],
    [
      'xl/pivotCache/pivotCacheRecords1.xml',
      `${HEAD}<pivotCacheRecords xmlns="${MAIN}" count="10">${ITEMS.map((x, i) => `<r><x v="${DISTINCT.indexOf(x)}"/><n v="${QTY[i]}"/><n v="${PRICE[i]}"/></r>`).join('')}</pivotCacheRecords>`,
      `${spread}.pivotCacheRecords+xml`,
    ],
  );
}

/** Bytes that stand for a macro project. They are no real project: whether Excel runs one is asked of a real file. */
function macro(b: Book, size = 4096): void {
  b.main = 'application/vnd.ms-excel.sheet.macroEnabled.main+xml';
  b.links = [
    ...(b.links ?? []),
    { type: 'http://schemas.microsoft.com/office/2006/relationships/vbaProject', target: 'vbaProject.bin' },
  ];
  b.defaults = [...(b.defaults ?? []), ['bin', 'application/vnd.ms-office.vbaProject']];
  (b.parts ??= []).push(['xl/vbaProject.bin', noise(size, 7)]);
}

function noise(size: number, seed: number): Buffer {
  const out = Buffer.alloc(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 16;
  }
  return out;
}

function formats(b: Book): void {
  b.dxfs =
    '<dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs>';
  b.sheets[0]!.after =
    '<conditionalFormatting sqref="B2:B11"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>6</formula></cfRule></conditionalFormatting>' +
    '<conditionalFormatting sqref="D2:D11"><cfRule type="colorScale" priority="2"><colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FFFFFFFF"/><color rgb="FF63BE7B"/></colorScale></cfRule></conditionalFormatting>';
}

function validations(b: Book): void {
  b.sheets[0]!.after =
    '<dataValidations count="2"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="A2:A11"><formula1>"Lamp,Chair,Desk"</formula1></dataValidation><dataValidation type="decimal" allowBlank="1" showErrorMessage="1" sqref="B2:B11"><formula1>0</formula1><formula2>Summary!$B$3*100</formula2></dataValidation></dataValidations>';
}

function comments(b: Book): void {
  b.sheets[0]!.after = '<legacyDrawing r:id="rId1"/>';
  b.sheets[0]!.links = [
    { type: 'vmlDrawing', target: '../drawings/vmlDrawing1.vml' },
    { type: 'comments', target: '../comments1.xml' },
  ];
  b.defaults = [['vml', 'application/vnd.openxmlformats-officedocument.vmlDrawing']];
  (b.parts ??= []).push(
    [
      'xl/drawings/vmlDrawing1.vml',
      '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype><v:shape id="_x0000_s1025" type="#_x0000_t202" style="position:absolute;margin-left:80pt;margin-top:5pt;width:104pt;height:64pt;z-index:1;visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:textbox/><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>2, 15, 2, 2, 4, 31, 6, 1</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>2</x:Row><x:Column>1</x:Column></x:ClientData></v:shape></xml>',
    ],
    [
      'xl/comments1.xml',
      `${HEAD}<comments xmlns="${MAIN}"><authors><author>E20</author></authors><commentList><comment ref="B3" authorId="0"><text><r><t>Count these again</t></r></text></comment></commentList></comments>`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml',
    ],
  );
}

function names(b: Book): void {
  b.names =
    '<definedName name="_xlnm.Print_Area" localSheetId="0">Data!$A$1:$E$13</definedName><definedName name="Amounts">Data!$D$2:$D$11</definedName><definedName name="Rate" localSheetId="0">Data!$B$3</definedName><definedName name="Rate">Summary!$B$3</definedName><definedName name="Unused">OFFSET(Data!$A$1,1,1)</definedName>';
  // Three names: a sheet of its own hides that of the workbook on that sheet only.
  b.sheets[0]!.rows.push(
    `<row r="14" spans="1:5">${fml('B14', 'Rate*2', 4)}${fml('D14', 'MAX(Amounts)', 278.5, 2).replace('278.5', String(Math.max(...QTY.map((q, i) => q * PRICE[i]!))))}</row>`,
  );
  b.sheets[0]!.dimension = 'A1:E14';
  b.sheets[1]!.rows.push(`<row r="4" spans="1:2">${fml('B4', 'Rate*2', 12)}</row>`);
  b.sheets[1]!.dimension = 'A1:B4';
  b.chain!.push('1!B14', '1!D14', '2!B4');
}

function image(b: Book): void {
  b.sheets[0]!.after = '<drawing r:id="rId1"/>';
  b.sheets[0]!.links = [{ type: 'drawing', target: '../drawings/drawing1.xml' }];
  b.defaults = [['png', 'image/png']];
  (b.parts ??= []).push(
    [
      'xl/drawings/drawing1.xml',
      drawing(
        `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Picture 1" descr="A plain square"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm>${frame}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`,
      ),
      DRAWING_TYPE,
    ],
    ['xl/drawings/_rels/drawing1.xml.rels', rels([{ type: 'image', target: '../media/image1.png' }])],
    ['xl/media/image1.png', png()],
  );
}

function outside(b: Book): void {
  const n = b.sheets.length + 4;
  b.links = [{ type: 'externalLink', target: 'externalLinks/externalLink1.xml' }];
  b.external = `<externalReferences><externalReference r:id="rId${n}"/></externalReferences>`;
  b.sheets[0]!.rows.push(
    `<row r="14" spans="1:5">${fml('B14', '[1]Prices!$B$2*B3', 3)}${fml('C14', '[1]Prices!$B$2+1', 2.5)}</row>`,
  );
  b.sheets[0]!.dimension = 'A1:E14';
  b.chain!.push('1!B14', '1!C14');
  (b.parts ??= []).push(
    [
      'xl/externalLinks/externalLink1.xml',
      `${HEAD}<externalLink xmlns="${MAIN}"><externalBook xmlns:r="${REL}" r:id="rId1"><sheetNames><sheetName val="Prices"/></sheetNames><sheetDataSet><sheetData sheetId="0"><row r="2"><cell r="B2"><v>1.5</v></cell></row></sheetData></sheetDataSet></externalBook></externalLink>`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml',
    ],
    [
      'xl/externalLinks/_rels/externalLink1.xml.rels',
      rels([{ type: 'externalLinkPath', target: 'prices.xlsx', external: true }]),
    ],
  );
}

const TABLE_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml';
const tablePart = (sheetLink: string) => {
  const columns = ['Item', 'Qty', 'Price', 'Amount', 'Note'];
  return {
    after: `<tableParts count="1"><tablePart r:id="${sheetLink}"/></tableParts>`,
    part: [
      'xl/tables/table1.xml',
      `${HEAD}<table xmlns="${MAIN}" id="1" name="Sales" displayName="Sales" ref="A1:E11" totalsRowShown="0"><autoFilter ref="A1:E11"/><tableColumns count="5">${columns.map((c, i) => `<tableColumn id="${i + 1}" name="${c}"/>`).join('')}</tableColumns><tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`,
      TABLE_TYPE,
    ] as [string, string, string],
  };
};

function slicer(b: Book): void {
  const { after, part } = tablePart('rId2');
  const n = b.sheets.length + 4;
  b.links = [
    {
      type: 'http://schemas.microsoft.com/office/2007/relationships/slicerCache',
      target: 'slicerCaches/slicerCache1.xml',
    },
  ];
  b.names = '<definedName name="Slicer_Item">#N/A</definedName>';
  b.tail = `<extLst><ext uri="{46BE6895-7355-4a93-B00E-2C351335B9C9}" xmlns:x15="${X15}"><x15:slicerCaches xmlns:x14="${X14}"><x14:slicerCache r:id="rId${n}"/></x15:slicerCaches></ext></extLst>`;
  b.sheets[0]!.links = [
    { type: 'drawing', target: '../drawings/drawing1.xml' },
    { type: 'table', target: '../tables/table1.xml' },
    {
      type: 'http://schemas.microsoft.com/office/2007/relationships/slicer',
      target: '../slicers/slicer1.xml',
    },
  ];
  b.sheets[0]!.after = `<drawing r:id="rId1"/>${after}<extLst><ext uri="{3A4CF648-6AED-40f4-86FF-DC5316D8AED3}" xmlns:x15="${X15}"><x14:slicerList xmlns:x14="${X14}"><x14:slicer r:id="rId3"/></x14:slicerList></ext></extLst>`;
  (b.parts ??= []).push(
    part,
    [
      'xl/drawings/drawing1.xml',
      drawing(
        `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:sle15="http://schemas.microsoft.com/office/drawing/2012/slicer" Requires="sle15"><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Item"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm>${frame}</xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/drawing/2010/slicer"><sle:slicer xmlns:sle="http://schemas.microsoft.com/office/drawing/2010/slicer" name="Item"/></a:graphicData></a:graphic></xdr:graphicFrame></mc:Choice><mc:Fallback><xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="0" name=""/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:xfrm>${frame}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:sp></mc:Fallback></mc:AlternateContent>`,
      ),
      DRAWING_TYPE,
    ],
    [
      'xl/slicers/slicer1.xml',
      `${HEAD}<slicers xmlns="${X14}"><slicer name="Item" cache="Slicer_Item" caption="Item" rowHeight="241300"/></slicers>`,
      'application/vnd.ms-excel.slicer+xml',
    ],
    [
      'xl/slicerCaches/slicerCache1.xml',
      `${HEAD}<slicerCacheDefinition xmlns="${X14}" name="Slicer_Item" sourceName="Item"><extLst><x:ext xmlns:x="${MAIN}" uri="{2F2917AC-EB37-4324-AD4E-5DD8C200BD13}"><x15:tableSlicerCache xmlns:x15="${X15}" tableId="1" column="1"/></x:ext></extLst></slicerCacheDefinition>`,
      'application/vnd.ms-excel.slicerCache+xml',
    ],
  );
}

function sparklines(b: Book): void {
  b.sheets[1]!.after = `<extLst><ext uri="{05C60535-1F16-4fd2-B633-F4F36F0B64E0}" xmlns:x14="${X14}"><x14:sparklineGroups xmlns:xm="${XM}"><x14:sparklineGroup displayEmptyCellsAs="gap"><x14:colorSeries rgb="FF376092"/><x14:sparklines><x14:sparkline><xm:f>Data!B2:B11</xm:f><xm:sqref>C1</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup></x14:sparklineGroups></ext></extLst>`;
}

function customXml(b: Book): void {
  b.rootLinks = [{ type: 'customXml', target: 'customXml/item1.xml' }];
  (b.parts ??= []).push(
    ['customXml/item1.xml', '<?xml version="1.0"?><note xmlns="urn:example:note"><to>nobody</to></note>'],
    ['customXml/_rels/item1.xml.rels', rels([{ type: 'customXmlProps', target: 'itemProps1.xml' }])],
    [
      'customXml/itemProps1.xml',
      `${HEAD}<ds:datastoreItem ds:itemID="{0E200E20-0E20-4E20-8E20-0E200E200E20}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="urn:example:note"/></ds:schemaRefs></ds:datastoreItem>`,
      'application/vnd.openxmlformats-officedocument.customXmlProperties+xml',
    ],
  );
}

// ---------------------------------------------------------------- small books for one question each

const small = (
  rows: string[],
  dimension: string,
  more: Partial<Book> = {},
  sheet: Partial<Sheet> = {},
): Book => ({
  sheets: [{ name: 'Data', rows, dimension, ...sheet }],
  strings: ['Name', 'Lamp', 'Chair', '<r><t>two </t></r><r><rPr><b/></rPr><t>runs</t></r>'],
  ...more,
});
const row = (r: number, ...cells: string[]) => `<row r="${r}">${cells.join('')}</row>`;

/** The mixed macro workbook: 160,000 rows, 80,000 formulas, a chart, a pivot table, a picture and a macro project. */
function big(withMacro: boolean): Book {
  const b = salesBook();
  chart(b);
  pivot(b);
  if (withMacro) macro(b, 600_000);
  const rows: string[] = [`<row r="1">${str('A1', 0, 1)}${str('B1', 1, 1)}</row>`];
  let x = 20;
  const next = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 100;
  for (let r = 2; r <= 160_001; r++) {
    const values = Array.from({ length: 12 }, (_, c) =>
      num(`${'BCDEFGHIJKLM'[c]}${r}`, next().toFixed(2), 2),
    );
    const first = Number(values[0]!.match(/<v>(.*)<\/v>/)![1]);
    if (r % 2 === 0) values.push(fml(`N${r}`, `B${r}*2`, first * 2));
    rows.push(`<row r="${r}">${str(`A${r}`, 5 + (r % 9))}${values.join('')}</row>`);
  }
  b.sheets.push({ name: 'Ledger', rows, dimension: 'A1:N160001' });
  return b;
}

const n = (v: number | string): Value => ({ n: String(v) });

export function* files(
  withBig: boolean,
): Generator<{ file: string; bytes: Buffer; cases: Omit<Case, 'file'>[] }> {
  const both = (extra: Record<string, number | string> = {}): Omit<Case, 'file'>[] => [
    { edit: 'number', changes: [NUMBER], derived: { ...NUMBER_DERIVED, ...extra }, group: 'feature' },
    { edit: 'text', changes: [TEXT], derived: TEXT_DERIVED, group: 'feature' },
  ];
  const feature = (change: (b: Book) => void) => {
    const b = salesBook();
    change(b);
    return build(b);
  };
  const FEATURES: [string, (b: Book) => void, Record<string, number>?][] = [
    ['chart.xlsx', chart],
    ['pivot.xlsx', pivot],
    ['macro.xlsm', (b) => macro(b)],
    ['formats.xlsx', formats],
    ['validations.xlsx', validations],
    ['comments.xlsx', comments],
    ['names.xlsx', names, { 'Data!B14': 15, 'Data!D14': 600 }],
    ['image.xlsx', image],
    ['outside-link.xlsx', outside, { 'Data!B14': 11.25 }],
    ['slicer.xlsx', slicer],
    ['sparklines.xlsx', sparklines],
    ['custom-xml.xlsx', customXml],
  ];
  for (const [file, change, extra] of FEATURES) yield { file, bytes: feature(change), cases: both(extra) };

  const one = (file: string, book: Book, cases: Omit<Case, 'file' | 'group'>[], group: Case['group']) => ({
    file,
    bytes: build(book),
    cases: cases.map((c) => ({ ...c, group })),
  });
  const set = (ref: string, value: Value, sheet = 'Data'): Edit => ({ sheet, ref, value });

  yield one(
    'shared-string.xlsx',
    small(
      [
        row(1, str('A1', 3), str('B1', 3)),
        row(2, str('A2', 1), str('B2', 1), fml('C2', 'A2&B2', 'LampLamp')),
        row(3, num('A3', 1)),
      ],
      'A1:C3',
    ),
    [
      { edit: 'number', changes: [set('A3', n(2))], derived: {} },
      { edit: 'text', changes: [set('A2', 'Sofa')], derived: { 'Data!C2': 'SofaLamp' } },
      { edit: 'rich', changes: [set('A1', 'plain')], derived: {} },
    ],
    'fixed',
  );
  // 2024-02-29 in both systems, and the days around the false leap day of 1900
  for (const [file, date1904, day, year] of [
    ['dates-1900.xlsx', false, 45351, 2024],
    ['dates-1904.xlsx', true, 45351 - 1462, 2024],
  ] as const) {
    yield one(
      file,
      small(
        [
          row(
            1,
            num('A1', day, 3),
            fml('B1', 'YEAR(A1)', year),
            fml('C1', 'A1+1', day + 1, 3),
            fml('D1', 'TEXT(A1,"yyyy-mm-dd")', '2024-02-29'),
            num('E1', 1),
          ),
        ],
        'A1:E1',
        { date1904 },
      ),
      [
        {
          edit: 'number',
          changes: [set('A1', { date: '2025-03-01' })],
          derived: { 'Data!B1': 2025, 'Data!C1': day + 367, 'Data!D1': '2025-03-01' },
        },
        { edit: 'text', changes: [set('E1', 'later')], derived: {} },
      ],
      'fixed',
    );
  }
  yield one(
    'branch.xlsx',
    small(
      [
        row(
          1,
          num('A1', 5),
          num('B1', 3),
          fml('C1', 'IF(A1>10,B1*2,D1)', 1),
          fml('D1', '1/1', 1),
          fml('E1', 'IF(A1>10,"high","low")', 'low'),
          fml('F1', 'IF(A1>10,1/0,A1)', 5),
          str('G1', 1),
        ),
      ],
      'A1:G1',
    ),
    [
      {
        edit: 'number',
        changes: [set('A1', n(12))],
        derived: { 'Data!C1': 6, 'Data!E1': 'high', 'Data!F1': '#DIV/0!' },
      },
      { edit: 'text', changes: [set('G1', 'other')], derived: {} },
    ],
    'fixed',
  );
  // PHONETIC and an add-in call stand for what a library does not know. Their values are what Excel had stored.
  const unknown = (independent: boolean) =>
    small(
      [
        row(
          1,
          num('A1', 5),
          fml('B1', independent ? '_xll.ACME.RATE(7)' : '_xll.ACME.RATE(A1)', 42),
          fml('C1', 'B1+1', 43),
          str('D1', 1),
          fml('E1', 'A1*2', 10),
        ),
      ],
      'A1:E1',
    );
  yield one(
    'unknown-function.xlsx',
    unknown(false),
    [
      {
        edit: 'number',
        changes: [set('A1', n(6))],
        derived: { 'Data!B1': '?', 'Data!C1': '?', 'Data!E1': 12 },
      },
      // Nobody can say what such a function reads, so it hangs on every cell.
      { edit: 'text', changes: [set('D1', 'other')], derived: { 'Data!B1': '?', 'Data!C1': '?' } },
    ],
    'fixed',
  );
  yield one(
    'unknown-elsewhere.xlsx',
    unknown(true),
    [
      {
        edit: 'number',
        changes: [set('A1', n(6))],
        derived: { 'Data!B1': '?', 'Data!C1': '?', 'Data!E1': 12 },
      },
    ],
    'extra',
  );

  // -------------------------------------------------------------- refusals
  const refuse = (file: string, book: Book, changes: Edit[], why: string) =>
    one(file, book, [{ edit: why, changes, derived: {}, refuse: why }], 'refusal');
  const plain = () => small([row(1, num('A1', 5), num('B1', 3), fml('C1', 'A1+B1', 8))], 'A1:C1');

  const signed = salesBook();
  const origin = `${PKG}/relationships/digital-signature`;
  signed.rootLinks = [{ type: `${origin}/origin`, target: '_xmlsignatures/origin.sigs' }];
  signed.defaults = [['sigs', 'application/vnd.openxmlformats-package.digital-signature-origin']];
  signed.parts = [
    ['_xmlsignatures/origin.sigs', ''],
    ['_xmlsignatures/_rels/origin.sigs.rels', rels([{ type: `${origin}/signature`, target: 'sig1.xml' }])],
    [
      '_xmlsignatures/sig1.xml',
      `${HEAD}<Signature xmlns="http://www.w3.org/2000/09/xmldsig#" Id="idPackageSignature"/>`,
      'application/vnd.openxmlformats-package.digital-signature-xmlsignature+xml',
    ],
  ];
  yield refuse('signed.xlsx', signed, [NUMBER], 'signed package');
  yield refuse('formula-value.xlsx', plain(), [set('A1', '=1+1')], 'formula as the new value');
  const shared = () =>
    small(
      [
        row(1, num('A1', 1), '<c r="B1"><f t="shared" ref="B1:B3" si="0">A1*2</f><v>2</v></c>', num('C1', 9)),
        row(2, num('A2', 2), '<c r="B2"><f t="shared" si="0"/><v>4</v></c>'),
        row(3, num('A3', 3), '<c r="B3"><f t="shared" si="0"/><v>6</v></c>'),
      ],
      'A1:C3',
    );
  yield refuse('shared-first.xlsx', shared(), [set('B1', n(1))], 'first cell of a shared formula');
  yield refuse('shared-member.xlsx', shared(), [set('B2', n(1))], 'member of a shared formula');
  const array = () =>
    small(
      [
        row(1, num('A1', 1), '<c r="B1"><f t="array" ref="B1:B3">A1:A3*2</f><v>2</v></c>', num('C1', 9)),
        row(2, num('A2', 2), num('B2', 4)),
        row(3, num('A3', 3), num('B3', 6)),
      ],
      'A1:C3',
    );
  yield refuse('array-child.xlsx', array(), [set('B2', n(1))], 'cell of an array formula');
  const META = `${HEAD}<metadata xmlns="${MAIN}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`;
  const spill = (): Book => {
    const b = array();
    b.sheets[0]!.rows[0] = b.sheets[0]!.rows[0]!.replace('<c r="B1">', '<c r="B1" cm="1">');
    b.links = [{ type: 'sheetMetadata', target: 'metadata.xml' }];
    b.parts = [
      [
        'xl/metadata.xml',
        META,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml',
      ],
    ];
    return b;
  };
  yield refuse('spill-child.xlsx', spill(), [set('B3', n(1))], 'cell of a spilled formula');
  const piv = salesBook();
  pivot(piv);
  yield refuse('pivot-output.xlsx', piv, [set('B5', n(1), 'Pivot')], 'output of a pivot table');
  yield refuse(
    'merged.xlsx',
    small(
      [row(1, num('A1', 5), '<c r="B1"/>', num('C1', 1))],
      'A1:C1',
      {},
      { after: '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>' },
    ),
    [set('B1', n(1))],
    'merged cell, not the first',
  );
  yield refuse('outside-used.xlsx', plain(), [set('F9', n(1))], 'cell outside the used range');
  yield refuse(
    'protected.xlsx',
    small(
      [row(1, num('A1', 5))],
      'A1',
      {},
      { after: '<sheetProtection sheet="1" objects="1" scenarios="1"/>' },
    ),
    [set('A1', n(1))],
    'protected sheet',
  );
  const table = () => {
    const b = salesBook();
    const { after, part } = tablePart('rId1');
    b.sheets[0]!.after = after;
    b.sheets[0]!.links = [{ type: 'table', target: '../tables/table1.xml' }];
    b.parts = [part];
    return b;
  };
  yield refuse('table-row.xlsx', table(), [set('A12', 'Sofa')], 'row added under a table');
  yield refuse('table-header.xlsx', table(), [set('B1', 'Count')], 'header of a named table');
  // A formula that nobody can bound counts as one that hangs on the cell, and so does what hangs on it.
  yield one(
    'indirect.xlsx',
    small(
      [
        row(
          1,
          num('A1', 5),
          str('B1', 1),
          fml('C1', 'INDIRECT("A"&1)', 5),
          fml('D1', 'C1+1', 6),
          fml('E1', '1+1', 2),
        ),
      ],
      'A1:E1',
    ),
    [{ edit: 'number', changes: [set('A1', n(1))], derived: { 'Data!C1': 1, 'Data!D1': 2 } }],
    'extra',
  );
  yield one(
    'offset.xlsx',
    small([row(1, num('A1', 5), num('B1', 0), fml('C1', 'OFFSET(A1,0,B1)', 5))], 'A1:C1'),
    [{ edit: 'number', changes: [set('B1', n(1))], derived: { 'Data!C1': 1 } }],
    'extra',
  );
  yield one(
    'unknown-name.xlsx',
    small([row(1, num('A1', 5), fml('B1', 'Missing+A1', '#NAME?').replace('t="str"', 't="e"'))], 'A1:B1'),
    [{ edit: 'number', changes: [set('A1', n(1))], derived: { 'Data!B1': '#NAME?' } }],
    'extra',
  );

  // -------------------------------------------------------------- what the brief does not ask, and real files hold
  yield one(
    'array-dependant.xlsx',
    array(),
    [{ edit: 'number', changes: [set('A2', n(5))], derived: { 'Data!B1': 2, 'Data!B2': 10, 'Data!B3': 6 } }],
    'extra',
  );
  yield one(
    'shared-dependant.xlsx',
    shared(),
    [{ edit: 'number', changes: [set('A2', n(5))], derived: { 'Data!B2': 10 } }],
    'extra',
  );
  yield one(
    'volatile.xlsx',
    small(
      [
        row(
          1,
          num('A1', 5),
          fml('B1', 'TODAY()', 45000, 3),
          fml('C1', 'RAND()', 0.25),
          fml('D1', 'A1*2', 10),
        ),
      ],
      'A1:D1',
    ),
    [{ edit: 'number', changes: [set('A1', n(6))], derived: { 'Data!D1': 12 } }],
    'extra',
  );
  yield refuse(
    'by-hand.xlsx',
    small([row(1, num('A1', 5), num('B1', 3), fml('C1', 'B1*2', 999), fml('D1', 'A1*2', 10))], 'A1:D1', {
      calcPr: '<calcPr calcId="191029" calcMode="manual"/>',
    }),
    [set('A1', n(6))],
    'a workbook that calculates by hand, with a dependant',
  );
  const structured = table();
  structured.sheets[1]!.rows.push(
    `<row r="4">${fml('B4', 'SUM(Sales[Qty])', 55)}${fml(
      'C4',
      'SUM(Sales[Price])',
      PRICE.reduce((a, c) => a + c, 0),
    )}</row>`,
  );
  structured.sheets[1]!.dimension = 'A1:C4';
  structured.chain!.push('2!B4', '2!C4');
  yield one(
    'table.xlsx',
    structured,
    [{ edit: 'number', changes: [NUMBER], derived: { ...NUMBER_DERIVED, 'Summary!B4': 60.5 } }],
    'extra',
  );
  yield one(
    'blank-cell.xlsx',
    small([row(1, num('A1', 5), '<c r="B1" s="2"/>', num('D1', 1), fml('E1', 'SUM(A1:D1)', 6))], 'A1:E1'),
    [
      { edit: 'styled', changes: [set('B1', n(2))], derived: { 'Data!E1': 8 } },
      { edit: 'absent', changes: [set('C1', n(2))], derived: { 'Data!E1': 8 } },
      { edit: 'clear', changes: [set('A1', null)], derived: { 'Data!E1': 1 } },
      { edit: 'boolean', changes: [set('D1', true)], derived: { 'Data!E1': 5 } },
    ],
    'extra',
  );
  yield refuse(
    'over-a-formula.xlsx',
    small([row(1, num('A1', 5), fml('B1', 'A1*2', 10), fml('C1', 'B1+1', 11))], 'A1:C1', {
      chain: ['1!B1', '1!C1'],
    }),
    [set('B1', n(4))],
    'cell that holds a formula',
  );
  yield refuse(
    'data-table.xlsx',
    small(
      [
        row(
          1,
          num('A1', 5),
          '<c r="B1"><f t="dataTable" ref="B1:B1" dt2D="0" dtr="0" r1="A1"/><v>5</v></c>',
          num('C1', 1),
        ),
      ],
      'A1:C1',
    ),
    [set('C1', n(4))],
    'a workbook with a data table',
  );
  yield refuse(
    'rich-value.xlsx',
    small([row(1, num('A1', 5), '<c r="B1" t="e" vm="1"><v>#VALUE!</v></c>')], 'A1:B1'),
    [set('B1', n(4))],
    'cell with a rich value',
  );
  yield refuse(
    'missing-row.xlsx',
    small([row(1, num('A1', 5)), row(3, num('A3', 5))], 'A1:A3'),
    [set('A2', n(4))],
    'a row that the file does not hold',
  );
  const totals = table();
  const [totalled] = totals.parts as [[string, string, string]];
  totalled[1] = totalled[1]
    .replace('ref="A1:E11" totalsRowShown="0"', 'ref="A1:E13" totalsRowCount="1"')
    .replace('<autoFilter ref="A1:E11"/>', '<autoFilter ref="A1:E12"/>');
  yield refuse('table-totals.xlsx', totals, [set('A13', 'Sum of all')], 'totals of a named table');

  if (withBig) {
    const cases = both().map((c) => ({ ...c, group: 'big' as const }));
    yield { file: 'big.xlsm', bytes: build(big(true)), cases };
    // The same without the macro, for a candidate that opens no macro workbook.
    yield { file: 'big-plain.xlsx', bytes: build(big(false)), cases };
  }
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (folder === undefined) throw new Error('node edits.ts <folder>');
  mkdirSync(folder, { recursive: true });
  const cases: Case[] = [];
  for (const f of files(!process.argv.includes('--no-big'))) {
    writeFileSync(join(folder, f.file), f.bytes);
    cases.push(...f.cases.map((c) => ({ file: f.file, ...c })));
    console.log(f.file, f.bytes.length);
  }
  writeFileSync(join(folder, 'cases.json'), `${JSON.stringify(cases, null, 1)}\n`);
}
