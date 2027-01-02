// Makes workbooks from invented data. The same call gives the same bytes.
import { type Part, type ZipFaults, writeZip } from './zip.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const esc = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** A text, a number, a truth value, nothing, or a cell with more to it. */
export type Content = string | number | boolean | null | CellMade;
export interface CellMade {
  /** The stored value as the file writes it. Missing: none is stored. */
  v?: string | number | boolean;
  /** A formula without its `=`. */
  f?: string;
  /** A format code. */
  z?: string;
  /** Another type than that of the value: `e` for an error, `d` for a day, `inlineStr`. */
  t?: string;
  /** More of the formula element: `t="shared" si="0"`. */
  fa?: string;
}
export interface SheetMade {
  name: string;
  rows: (readonly Content[])[];
  /** The number of the first row. */
  from?: number;
  merges?: string[];
  hiddenRows?: number[];
  hiddenColumns?: string;
  state?: 'hidden' | 'veryHidden';
  isProtected?: boolean;
  /** Named tables of this sheet. */
  tables?: { name: string; ref: string; totals?: number; header?: number }[];
  /** Children of the worksheet after the cells. */
  after?: string;
}
export interface BookMade {
  sheets: SheetMade[];
  date1904?: boolean;
  calc?: string;
  names?: string;
  parts?: Part[];
  /** Writes as other programs do: a prefix on each name, no places on cells, texts in the cells. */
  style?: 'excel' | 'prefixed' | 'bare';
}

export const letter = (n: number): string =>
  n <= 26 ? String.fromCharCode(64 + n) : letter(Math.floor((n - 1) / 26)) + letter(((n - 1) % 26) + 1);
const isMade = (c: Content): c is CellMade => typeof c === 'object' && c !== null;

export const relations = (links: readonly (readonly [id: string, type: string, target: string])[]): string =>
  `${HEAD}<Relationships xmlns="${PKG}">${links
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`)
    .join('')}</Relationships>`;

/** The parts of a workbook, so that a test can change one. */
export function bookParts(book: BookMade): Part[] {
  const strings: string[] = [];
  const places = new Map<string, number>();
  const formats: string[] = [];
  const at = (list: string[], text: string): number => {
    const found = list.indexOf(text);
    return found >= 0 ? found : list.push(text) - 1;
  };
  const shared = (text: string): number => {
    let i = places.get(text);
    if (i === undefined) places.set(text, (i = strings.push(text) - 1));
    return i;
  };
  const isBare = book.style === 'bare';
  const cell = (c: Content, ref: string): string => {
    if (c === null) return '';
    const made: CellMade = isMade(c) ? c : { v: c };
    const { v, f, z, t, fa = '' } = made;
    const style = z === undefined ? '' : ` s="${at(formats, z) + 1}"`;
    const place = isBare ? '' : ` r="${ref}"`;
    const formula = f === undefined ? '' : f === '' ? `<f ${fa}/>` : `<f ${fa}>${esc(f)}</f>`;
    if (v === undefined) return `<c${place}${style}>${formula}</c>`;
    if (t !== undefined && t !== 'inlineStr')
      return `<c${place}${style} t="${t}">${formula}<v>${esc(String(v))}</v></c>`;
    if (typeof v === 'number') return `<c${place}${style}>${formula}<v>${v}</v></c>`;
    if (typeof v === 'boolean') return `<c${place}${style} t="b">${formula}<v>${v ? 1 : 0}</v></c>`;
    if (f !== undefined) return `<c${place}${style} t="str">${formula}<v>${esc(v)}</v></c>`;
    // Digits kept as the text in which a program wrote them.
    if (v.startsWith('#raw:')) return `<c${place}${style}><v>${esc(v.slice(5))}</v></c>`;
    return isBare || t === 'inlineStr'
      ? `<c${place}${style} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`
      : `<c${place}${style} t="s"><v>${shared(v)}</v></c>`;
  };
  const parts: Part[] = [['_rels/.rels', relations([['rId1', 'officeDocument', 'xl/workbook.xml']])]];
  let tables = 0;
  book.sheets.forEach((s, i) => {
    const from = s.from ?? 1;
    const rows = s.rows.map((cells, k) => {
      const row = from + k;
      const hidden = s.hiddenRows?.includes(row) === true ? ' hidden="1"' : '';
      return `<row${isBare ? '' : ` r="${row}"`}${hidden}>${cells.map((c, n) => cell(c, `${letter(n + 1)}${row}`)).join('')}</row>`;
    });
    const own = (s.tables ?? []).map((t) => ({ ...t, id: ++tables }));
    parts.push([
      `xl/worksheets/sheet${i + 1}.xml`,
      `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">${
        s.hiddenColumns === undefined
          ? ''
          : `<cols><col min="${s.hiddenColumns.split('-')[0]}" max="${s.hiddenColumns.split('-').at(-1)}" hidden="1"/></cols>`
      }<sheetData>${rows.join('')}</sheetData>${s.isProtected === true ? '<sheetProtection sheet="1"/>' : ''}${
        s.merges === undefined
          ? ''
          : `<mergeCells>${s.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
      }${s.after ?? ''}${own.length === 0 ? '' : `<tableParts>${own.map((t) => `<tablePart r:id="t${t.id}"/>`).join('')}</tableParts>`}</worksheet>`,
    ]);
    if (own.length > 0)
      parts.push([
        `xl/worksheets/_rels/sheet${i + 1}.xml.rels`,
        relations(own.map((t) => [`t${t.id}`, 'table', `../tables/table${t.id}.xml`])),
      ]);
    for (const t of own)
      parts.push([
        `xl/tables/table${t.id}.xml`,
        `${HEAD}<table xmlns="${MAIN}" id="${t.id}" name="${t.name}" displayName="${t.name}" ref="${t.ref}"${t.totals === undefined ? '' : ` totalsRowCount="${t.totals}"`}${t.header === undefined ? '' : ` headerRowCount="${t.header}"`}/>`,
      ]);
  });
  parts.push([
    'xl/workbook.xml',
    `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><workbookPr${book.date1904 === true ? ' date1904="1"' : ''}/><sheets>${book.sheets
      .map(
        (s, i) =>
          `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.state === undefined ? '' : ` state="${s.state}"`} r:id="rId${i + 1}"/>`,
      )
      .join(
        '',
      )}</sheets>${book.names === undefined ? '' : `<definedNames>${book.names}</definedNames>`}${book.calc ?? ''}</workbook>`,
  ]);
  parts.push([
    'xl/_rels/workbook.xml.rels',
    relations([
      ...book.sheets.map((_, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`] as const),
      ...([
        ['s1', 'styles', 'styles.xml'],
        ['s2', 'sharedStrings', 'sharedStrings.xml'],
      ] as const),
    ]),
  ]);
  parts.push([
    'xl/styles.xml',
    `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts>${formats.map((z, i) => `<numFmt numFmtId="${200 + i}" formatCode="${esc(z)}"/>`).join('')}</numFmts><cellXfs><xf numFmtId="0"/>${formats.map((_, i) => `<xf numFmtId="${200 + i}"/>`).join('')}</cellXfs></styleSheet>`,
  ]);
  parts.push([
    'xl/sharedStrings.xml',
    `${HEAD}<sst xmlns="${MAIN}">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`,
  ]);
  parts.push(...(book.parts ?? []));
  return book.style === 'prefixed' ? parts.map(prefixed) : parts;
}

/** The same XML with `x:` before each name, as the toolkit of Microsoft for programs writes it. */
function prefixed([name, content]: Part): Part {
  if (typeof content !== 'string' || !content.includes(`xmlns="${MAIN}"`)) return [name, content];
  return [
    name,
    content.replace(`xmlns="${MAIN}"`, `xmlns:x="${MAIN}"`).replaceAll(/<(\/?)([a-zA-Z])/g, '<$1x:$2'),
  ];
}

export const makeBook = (book: BookMade, o: ZipFaults = {}): Buffer => writeZip(bookParts(book), o);
/** One sheet named Data. */
export const oneSheet = (
  rows: SheetMade['rows'],
  o: Partial<SheetMade> & { book?: Partial<BookMade> } = {},
): Buffer => {
  const { book, ...sheet } = o;
  return makeBook({ sheets: [{ name: 'Data', rows, ...sheet }], ...book });
};
