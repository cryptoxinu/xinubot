import type { Json, JsonObject } from '@xinu/proto';
import { cellDigits } from '../decimal.ts';
import { type Format, formatBy } from '../formats.ts';
import { Grid, HOLDS, Room, checkPlace } from '../grid.ts';
import { LIMITS, broken } from '../limits.ts';
import type { Range } from '../refs.ts';
import type { Kept } from '../types.ts';
import type { Book, NamedTable, Sheet, SheetEntry } from '../xlsx/workbook.ts';

/** What a service says of a sheet beside its cells, and what a change of it needs to know. */
export interface OnlineSheet {
  id: number;
  /** How far the sheet goes, with its empty rows and columns. */
  rows: number;
  columns: number;
  /** Ranges in which this account may write nothing, or where whoever writes is warned first, but for those in `open`. */
  kept: { at: Range; open: Range[] }[];
  /** Cells that a formula of another cell fills. Nobody writes over them without a loss. */
  filled: Set<number>;
  /** The numbers of days before March 1900, which the reader keeps as days. */
  olds?: Map<number, number>;
  /** What cells have beside their values, by row and column. A service tells it of each cell. */
  marks?: Marks;
  /** The same of a workbook, whose reader knows it of a whole sheet alone. */
  beside?: string[];
}
/** `rule`: what may be typed in. `has`: what goes with the cell and is no value. */
export interface Mark {
  has: ('a note' | 'a link' | 'a chip' | 'words with a look of their own')[];
  rule?: string;
}
export type Marks = Map<number, Map<number, Mark>>;

const object = (v: Json | undefined): JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {};
const list = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v.map(object) : []);
const text = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
const count = (v: Json | undefined): number => {
  const n = v === undefined ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 10_000_000) throw broken('the service names a place that is none');
  return n;
};

const idOf = (v: Json | undefined): number => {
  const id = v === undefined ? 0 : Number(v);
  if (!Number.isSafeInteger(id) || id < 0) throw broken('a sheet of it has no id');
  return id;
};

/** A range of the service counts from 0 and leaves its end out. One without an end goes to the end of the sheet. */
export function rangeIn(o: JsonObject, whole: { rows: number; columns: number }): Range {
  const end = (v: Json | undefined, most: number): number => (v === undefined ? most : count(v));
  return {
    ...{ top: count(o['startRowIndex']) + 1, bottom: end(o['endRowIndex'], whole.rows) },
    ...{ left: count(o['startColumnIndex']) + 1, right: end(o['endColumnIndex'], whole.columns) },
  };
}

/** The look of a kind for which the sheet names no pattern: that of its language, which only the service knows. */
const USUAL: Readonly<Record<string, string | undefined>> = {
  ...{ DATE: 'yyyy-mm-dd', DATE_TIME: 'yyyy-mm-dd h:mm:ss', TIME: 'h:mm:ss' },
  ...{ PERCENT: '0.00%', NUMBER: '#,##0.00', CURRENCY: '#,##0.00', SCIENTIFIC: '0.00E+00' },
};
const DAY_MS = 86_400_000;
/** The number of January 1, 1970: the service counts days from December 30, 1899. */
const FIRST_DAY = 25_569;
/** From this number on the days of a workbook of 1900 are the same. */
const SAME_DAYS = 61;

/** Days before March 1900, which a workbook of Excel has under another number or not at all. */
function oldMoment(n: number): string | null {
  const at = new Date(Math.round((n - FIRST_DAY) * DAY_MS));
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1) return null;
  const said = at.toISOString();
  return said.endsWith('T00:00:00.000Z') ? said.slice(0, 10) : said.slice(0, 19);
}

/** The formats of all cells, each kept once. */
class Formats {
  readonly all: Format[] = [formatBy('General')];
  readonly #known = new Map<string, number>();
  of(given: JsonObject): number {
    const kind = text(given['type']);
    const code = text(given['pattern']) || USUAL[kind] || '';
    if (code === '' || kind === 'TEXT') return 0;
    const key = `${kind} ${code}`;
    let at = this.#known.get(key);
    if (at === undefined) {
      at = this.all.push(formatBy(code)) - 1;
      this.#known.set(key, at);
    }
    // The packed cells hold a format in two bytes. No sheet of a person has so many.
    if (at > 65_535) throw broken('it has too many formats');
    return at;
  }
}

interface Seen {
  filled: Set<number>;
  olds: Map<number, number>;
  marks: Marks;
}
/** What nobody puts back who writes the value of the cell again. Null: nothing. */
function markOf(cell: JsonObject): Mark | null {
  const [entered, link] = [object(cell['userEnteredValue']), text(cell['hyperlink'])];
  const own = text(entered['stringValue']);
  // An address that is typed is a link by itself, and that of a formula comes with it.
  const isOwn =
    entered['formulaValue'] !== undefined ||
    link.replace(/^\w+:(?:\/\/)?/, '') === own.replace(/^\w+:(?:\/\/)?/, '');
  const has: Mark['has'] = [
    ...(text(cell['note']) === '' ? [] : (['a note'] as const)),
    ...(link === '' || isOwn ? [] : (['a link'] as const)),
    ...(list(cell['chipRuns']).some((r) => r['chip'] !== undefined) ? (['a chip'] as const) : []),
    ...(list(cell['textFormatRuns']).length > 0 ? (['words with a look of their own'] as const) : []),
  ];
  const { dataValidation: rule } = cell;
  if (rule === undefined) return has.length === 0 ? null : { has };
  return { has, rule: JSON.stringify(rule) };
}
function fill(
  grid: Grid,
  data: readonly JsonObject[],
  formats: Formats,
  { filled, olds, marks }: Seen,
): void {
  for (const part of data) {
    const [top, left] = [count(part['startRow']), count(part['startColumn'])];
    for (const [i, row] of list(part['rowData']).entries())
      for (const [k, cell] of list(row['values']).entries()) {
        const at = add(grid, { row: top + i + 1, column: left + k + 1 }, cell, formats, olds);
        if (at !== null && cell['userEnteredValue'] === undefined) filled.add(at);
        const mark = markOf(cell);
        if (mark === null) continue;
        const inRow = marks.get(top + i + 1) ?? new Map<number, Mark>();
        marks.set(top + i + 1, inRow.set(left + k + 1, mark));
      }
    for (const [i, m] of list(part['rowMetadata']).entries())
      if (m['hiddenByUser'] === true || m['hiddenByFilter'] === true) grid.hiddenRows.add(top + i + 1);
    for (const [i, m] of list(part['columnMetadata']).entries())
      if (m['hiddenByUser'] === true)
        grid.hiddenColumns.push({ top: 1, bottom: LIMITS.rows, left: left + i + 1, right: left + i + 1 });
  }
}

/** Null for a cell with nothing in it, which may still have a look. */
function add(
  grid: Grid,
  { row, column }: { row: number; column: number },
  cell: JsonObject,
  formats: Formats,
  olds: Map<number, number>,
): number | null {
  const [entered, is] = [object(cell['userEnteredValue']), object(cell['effectiveValue'])];
  const formula = text(entered['formulaValue']);
  if (Object.keys(is).length === 0 && formula === '') return null;
  checkPlace(row, column);
  const style = formats.of(object(object(cell['effectiveFormat'])['numberFormat']));
  const at = ((): number => {
    const { numberValue: n, stringValue: s, boolValue: b, errorValue: e } = is;
    if (typeof n === 'number') {
      if (cellDigits(String(n)) == null) throw broken('a number of it is none');
      const isDay = /^date/.test(formats.all[style]?.kind ?? '');
      const old = isDay && n < SAME_DAYS ? oldMoment(n) : null;
      if (old === null) return grid.add(row, column, HOLDS.number, String(n), style);
      const at = grid.add(row, column, HOLDS.moment, old);
      olds.set(at, n);
      return at;
    }
    if (typeof s === 'string') return grid.add(row, column, HOLDS.text, s, style);
    if (typeof b === 'boolean') return grid.add(row, column, HOLDS.bool, b ? '1' : '0', style);
    if (e !== undefined)
      return grid.add(row, column, HOLDS.error, ERRORS[text(object(e)['type'])] ?? '#ERROR!');
    return grid.add(row, column, HOLDS.nothing, '');
  })();
  if (formula !== '') grid.formulas.set(at, formula.replace(/^=/, ''));
  return at;
}
const ERRORS: Readonly<Record<string, string | undefined>> = {
  ...{ NULL_VALUE: '#NULL!', DIVIDE_BY_ZERO: '#DIV/0!', VALUE: '#VALUE!', REF: '#REF!', NAME: '#NAME?' },
  ...{ NUM: '#NUM!', N_A: '#N/A', LOADING: 'Loading...' },
};

/** What lies on a sheet and is no cell. */
function keptOn(sheet: JsonObject): Kept[] {
  const has = (name: string): boolean => list(sheet[name]).length > 0;
  return [
    ...(has('charts') ? (['charts'] as const) : []),
    ...(has('conditionalFormats') ? (['conditional_formats'] as const) : []),
    ...(has('slicers') ? (['slicers'] as const) : []),
  ];
}
const hasPivot = (data: readonly JsonObject[]): boolean =>
  data.some((d) =>
    list(d['rowData']).some((r) => list(r['values']).some((c) => c['pivotTable'] !== undefined)),
  );

/** A sheet of Google as its service tells it (`connections/files/google-sheets.ts` says what is asked for). */
export function openGoogleSheet(bytes: Buffer, today: string): Book {
  const said = ((): JsonObject => {
    try {
      return object(JSON.parse(bytes.toString('utf8')) as Json);
    } catch {
      throw broken('the service answered in a way that nobody can read');
    }
  })();
  const sheets = list(said['sheets']);
  if (sheets.length === 0) throw broken('it has no sheet');
  const formats = new Formats();
  const shared = { strings: [], formats: formats.all, from1904: false, unverified: false };
  const room = new Room();
  const [entries, tables, keeps]: [SheetEntry[], NamedTable[], Set<Kept>] = [[], [], new Set()];
  const [read, online] = [new Map<string, Sheet>(), new Map<string, OnlineSheet>()];
  for (const sheet of sheets) {
    const about = object(sheet['properties']);
    const name = text(about['title']);
    const size = object(about['gridProperties']);
    const whole = { rows: count(size['rowCount']), columns: count(size['columnCount']) };
    // One that holds a single chart, or a table of a data warehouse, has no cells.
    const isGrid = (text(about['sheetType']) || 'GRID') === 'GRID';
    const visibility = about['hidden'] === true ? 'hidden' : 'visible';
    entries.push({ name, visibility, part: isGrid ? name : null });
    const grid = new Grid(name, shared, room);
    const data = list(sheet['data']);
    const seen: Seen = { filled: new Set(), olds: new Map(), marks: new Map() };
    if (isGrid) fill(grid, data, formats, seen);
    grid.merges = list(sheet['merges']).map((m) => rangeIn(m, whole));
    const kept = list(sheet['protectedRanges']).flatMap((p) => {
      const mayWrite = p['requestingUserCanEdit'] !== false && p['warningOnly'] !== true;
      const open = list(p['unprotectedRanges']).map((r) => rangeIn(r, whole));
      return mayWrite ? [] : [{ at: rangeIn(object(p['range']), whole), open }];
    });
    for (const t of list(sheet['tables'])) {
      const range = rangeIn(object(t['range']), whole);
      if (text(t['name']) !== '' && range.bottom >= range.top)
        tables.push({ name: text(t['name']), sheet: name, range, headerRows: 1, totalsRows: 0 });
    }
    const own = new Set([...keptOn(sheet), ...(hasPivot(data) ? (['pivot_tables'] as const) : [])]);
    for (const k of own) keeps.add(k);
    const isAll = (r: Range): boolean =>
      r.top === 1 && r.left === 1 && r.bottom >= whole.rows && r.right >= whole.columns;
    const isClosed = kept.some((k) => isAll(k.at));
    read.set(name.toLowerCase(), { grid, facts: { protected: isClosed, keeps: own } });
    online.set(name, { id: idOf(about['sheetId']), ...whole, kept, ...seen });
  }
  if (read.size !== entries.length) throw broken('two sheets have one name');
  const ranges = list(said['namedRanges']).flatMap((n) => {
    const at = object(n['range']);
    const of = [...online.values()].find((o) => o.id === idOf(at['sheetId']));
    return of === undefined ? [] : [{ name: text(n['name']), sheetId: of.id, at: rangeIn(at, of) }];
  });
  if (ranges.length > 0) keeps.add('names');
  return {
    ...{ kind: 'gsheet', dates: '1900', calc: 'auto', signed: false, today },
    ...{ entries, tables, keeps, online, ranges, doubts: [], notes: [] },
    sheet: (name) => Promise.resolve(read.get(name.toLowerCase()) ?? null),
  };
}
