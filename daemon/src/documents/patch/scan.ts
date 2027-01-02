import { DocFault, broken, needsApp } from '../limits.ts';
import type { WaysOut } from './functions.ts';
import {
  type Area,
  type Formula,
  type Names,
  type Reference,
  Unbounded,
  areaOf,
  columnNumber,
  references,
  written,
} from './references.ts';
import { attribute } from './zip.ts';

/** One `<c>` element in the text of its sheet. */
export interface CellAt {
  from: number;
  /** Where its tag ends. */
  head: number;
  to: number;
  attributes: string;
}
export interface RowAt {
  /** Where its tag begins and ends. */
  from: number;
  head: number;
  attributes: string;
  cells: { column: number; from: number }[];
  end: number;
}
/** What a change needs to know of a sheet, as places in its text. */
export interface Scanned {
  index: number;
  name: string;
  part: string;
  text: string;
  /** Of its names: `x:` or nothing. */
  prefix: string;
  /** Only in the rows that are changed. */
  cells: Map<string, CellAt>;
  rows: Map<number, RowAt>;
  /** Rows without a cell, which end with their tag. */
  bare: Map<number, Pick<RowAt, 'from' | 'head' | 'attributes'>>;
  formulas: Formula[];
  arrays: Area[];
  used: Area;
}

const MAIN = [
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main',
];

/** The prefix of the main names in a part. A part in another shape is not touched. */
export function prefixOf(text: string, root: string): string {
  if (text.includes('<!'))
    throw new DocFault('unsupported', 'the file is written in a form that is not changed here, only read');
  const m = new RegExp(`<((?:[\\w.-]+:)?)${root}(?=[\\s>])([^>]*)>`).exec(text);
  const prefix = m?.[1] ?? '';
  const space = attribute(m?.[2] ?? '', prefix === '' ? 'xmlns' : `xmlns:${prefix.slice(0, -1)}`);
  if (m === null || !MAIN.includes(space ?? ''))
    throw new DocFault('unsupported', 'the file is written in a form that is not changed here, only read');
  return prefix;
}

export const cellKey = (row: number, column: number): string => `${row},${column}`;

/** Goes once over the cells of a sheet. `wanted`: the rows that a change names. */
export function scan(
  o: { index: number; name: string; part: string; text: string },
  known: Names,
  wanted: Pick<ReadonlySet<number>, 'has'>,
  waysOut: WaysOut,
): Scanned {
  const { text, index } = o;
  const p = prefixOf(text, 'worksheet');
  const used: Area = { sheet: index, top: Infinity, left: Infinity, bottom: 0, right: 0 };
  const sheet: Scanned = {
    ...{ ...o, prefix: p, cells: new Map(), rows: new Map(), bare: new Map() },
    ...{ formulas: [], arrays: [], used },
  };
  const start = text.indexOf(`<${p}sheetData`);
  if (start < 0) return sheet;
  const masters = new Map<string, Pick<Formula, 'reads' | 'row' | 'column' | 'waysOut' | 'text'>>();
  const tag = new RegExp(`<${p}(row|c)(?=[\\s/>])([^>]*)>|</${p}(row|sheetData)>`, 'g');
  const formulaTag = new RegExp(`<${p}f(?=[\\s/>])([^>]*)>`, 'g');
  const close = `</${p}c>`;
  tag.lastIndex = start;
  let [row, column, nextFormula] = [0, 0, 0];

  const formulaIn = (head: number, to: number): void => {
    formulaTag.lastIndex = head;
    const f = formulaTag.exec(text);
    if (f === null || f.index >= to) return;
    const tagged = f[1] ?? '';
    const kind = attribute(tagged, 't');
    if (kind === 'dataTable')
      throw needsApp('the workbook has a data table (What-If Analysis), which only the app works out');
    const from = formulaTag.lastIndex;
    const isBare = tagged.endsWith('/');
    const end = isBare ? from : text.indexOf(`</${p}f>`, from);
    const body = written(text.slice(from, end));
    const group = attribute(tagged, 'si') ?? '';
    const formula: Formula = {
      ...{ sheet: index, row, column, reads: [], down: 0, along: 0, waysOut: [] },
      ...{ text: body, isShared: kind === 'shared' },
      at: { from: f.index, body: from, end, to: isBare ? end : end + `</${p}f>`.length },
      out: { sheet: index, top: row, left: column, bottom: row, right: column },
    };
    if (kind === 'shared' && body === '') {
      const master = masters.get(group);
      if (master === undefined) throw broken('a shared formula has no first cell');
      formula.reads = master.reads;
      formula.waysOut = master.waysOut;
      formula.text = master.text;
      formula.down = row - master.row;
      formula.along = column - master.column;
    } else {
      formula.reads = readsOf(body, index, known);
      formula.waysOut = waysOut(body);
      if (kind === 'shared') masters.set(group, { ...formula });
    }
    if (kind === 'array') {
      const area = areaOf(index, attribute(tagged, 'ref') ?? '');
      if (area === null) throw broken('an array formula has no sound range');
      formula.out = area;
      sheet.arrays.push(area);
    }
    sheet.formulas.push(formula);
  };

  for (let m = tag.exec(text); m !== null && m[3] !== 'sheetData'; m = tag.exec(text)) {
    if (m[3] === 'row') {
      const open = sheet.rows.get(row);
      if (open !== undefined) open.end = m.index;
      continue;
    }
    const attributes = m[2] ?? '';
    if (m[1] === 'row') {
      row = Number(attribute(attributes, 'r') ?? row + 1);
      column = 0;
      const at = { from: m.index, head: tag.lastIndex, attributes };
      if (wanted.has(row))
        if (attributes.endsWith('/')) sheet.bare.set(row, at);
        else sheet.rows.set(row, { ...at, cells: [], end: 0 });
      continue;
    }
    const given = /(?:^|\s)r\s*=\s*["']([A-Z]+)(\d+)["']/.exec(attributes);
    if (given !== null && Number(given[2]) !== row) throw broken('a cell lies outside its row');
    column = given === null ? column + 1 : columnNumber(given[1] ?? '');
    const head = tag.lastIndex;
    const closing = attributes.endsWith('/') ? head - close.length : text.indexOf(close, head);
    if (closing < 0) throw broken('a cell has no end');
    const to = closing + close.length;
    tag.lastIndex = to;
    used.top = Math.min(used.top, row);
    used.bottom = Math.max(used.bottom, row);
    used.left = Math.min(used.left, column);
    used.right = Math.max(used.right, column);
    if (wanted.has(row)) {
      sheet.rows.get(row)?.cells.push({ column, from: m.index });
      sheet.cells.set(cellKey(row, column), { from: m.index, head, to, attributes });
    }
    if (nextFormula < head) {
      nextFormula = text.indexOf(`<${p}f`, head);
      if (nextFormula < 0) nextFormula = Infinity;
    }
    if (nextFormula < to) formulaIn(head, to);
  }
  return sheet;
}

export function readsOf(formula: string, sheet: number, known: Names): Reference[] | null {
  try {
    return references(formula, sheet, known);
  } catch (e) {
    if (e instanceof Unbounded) return null;
    throw e;
  }
}
