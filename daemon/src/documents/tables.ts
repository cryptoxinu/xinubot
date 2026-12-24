import { type Column, inspect } from './columns.ts';
import { dateText } from './dates.ts';
import { type Decimal, ZERO, add, format, isClose, magnitude, parse, slackOf } from './decimal.ts';
import type { Grid, Value } from './grid.ts';
import { LIMITS, tooLarge, wrong } from './limits.ts';
import { numberText } from './numbers.ts';
import {
  type Range,
  cellsOf,
  columnOf,
  isIn,
  letterOf,
  overlap,
  parsePlace,
  parseRange,
  placeText,
  rangeText,
} from './refs.ts';
import type { Reading, TableInfo, TableRef } from './types.ts';
import { plainCall } from './xlsx/formula.ts';
import type { Book, NamedTable, Sheet } from './xlsx/workbook.ts';

/** Where a table lies and what its rows are. What its columns hold is read when somebody asks. */
export interface Table {
  id: string;
  grid: Grid;
  range: Range;
  kind: 'named' | 'found';
  headerRows: number;
  /** Its columns from left to right. A name that comes twice has a number behind it. */
  names: string[];
  /** The rows of data by their place in the grid, a row that looks like a total included. */
  rows: number[];
  totals: 'none' | 'marked' | 'maybe';
  /** The places of the rows that are totals or look like one. */
  totalRows: number[];
  /** What the column at this place holds. All of its cells are read when it is asked for first. */
  column(i: number): Column;
}

/** Rows at the top that are looked at for a header. */
const TOP_ROWS = 12;
const MAX_BLOCKS = 5_000;

/** Parts the cells into blocks with an empty row or an empty column around each. */
export function blocksOf(grid: Grid, skip: readonly Range[]): Range[] {
  const out: Range[] = [];
  const left: Range[] = grid.used === null ? [] : [grid.used];
  for (let region = left.pop(); region !== undefined; region = left.pop()) {
    const rows: [number, number][] = [];
    const width = region.right - region.left + 1;
    const filled = new Uint8Array(width);
    const { left: from } = region;
    grid.each(region, (_, row, column) => {
      if (skip.some((s) => isIn(s, row, column))) return;
      const last = rows.at(-1);
      if (last === undefined || row > last[1] + 1) rows.push([row, row]);
      else last[1] = row;
      filled[column - from] = 1;
    });
    const columns: [number, number][] = [];
    for (let i = 0; i < width; i++) {
      if (filled[i] === 0) continue;
      const last = columns.at(-1);
      if (last === undefined || i > last[1] + 1) columns.push([i, i]);
      else last[1] = i;
    }
    if (rows.length + out.length + left.length > MAX_BLOCKS)
      throw tooLarge(
        `the sheet "${grid.name}" falls into more than ${MAX_BLOCKS} separate blocks. Give a range`,
      );
    if (rows.length === 1 && columns.length === 1) {
      const [[top, bottom] = [0, 0]] = rows;
      const [[a, b] = [0, 0]] = columns;
      out.push({ top, bottom, left: from + a, right: from + b });
    } else if (rows.length > 1) left.push(...rows.map(([top, bottom]) => ({ ...region, top, bottom })));
    else left.push(...columns.map(([a, b]) => ({ ...region, left: from + a, right: from + b })));
  }
  return out.sort((a, b) => a.top - b.top || a.left - b.left);
}

type Look = 'none' | 'word' | 'value';
/** A word can stand in a header. A text that is a number or a day, as in a CSV, cannot. */
const lookOf = (v: Value): Look =>
  v.kind === 'empty'
    ? 'none'
    : v.kind !== 'text' || numberText(v.text) !== null || dateText(v.text) !== null
      ? 'value'
      : 'word';

interface TopRow {
  row: number;
  looks: Look[];
  texts: string[];
  words: number;
  values: number;
  filled: number;
}

function topRow(grid: Grid, block: Range, row: number): TopRow {
  const values = Array.from({ length: block.right - block.left + 1 }, (_, i) =>
    grid.value(grid.find(row, block.left + i)),
  );
  const looks = values.map(lookOf);
  const [words, all] = [looks.filter((l) => l === 'word').length, looks.filter((l) => l !== 'none').length];
  return { row, looks, texts: values.map((v) => v.text.trim()), words, values: all - words, filled: all };
}

/** `Product, 2024, 2025, 2026`: years or days in even steps, with words, are names of columns too. */
function isSteps(grid: Grid, block: Range, r: TopRow): boolean {
  const numbers = r.looks.flatMap((l, i) => {
    if (l !== 'value') return [];
    const v = grid.value(grid.find(r.row, block.left + i));
    const day = v.kind === 'date' ? v.text : (dateText(v.text)?.days.ymd ?? '');
    return [
      /^(?:19|20|21)\d{2}$/.test(v.text)
        ? Number(v.text)
        : day === ''
          ? NaN
          : Number(day.replaceAll('-', '').slice(0, 6)),
    ];
  });
  const steps = numbers.slice(1).map((n, i) => n - (numbers[i] ?? NaN));
  return r.words > 0 && numbers.length > 1 && steps.every((s) => s === steps[0] && s !== 0);
}

interface Header {
  top: number;
  rows: number;
}
/** The rows with the names of the columns, below a title if there is one. Null when nothing looks like it. */
function headerOf(grid: Grid, block: Range): Header | null {
  const width = block.right - block.left + 1;
  const last = Math.min(block.bottom, block.top + TOP_ROWS - 1);
  const rows: TopRow[] = [];
  for (let row = block.top; row <= last; row++) rows.push(topRow(grid, block, row));
  let at = 0;
  // A title is one cell, or one merged range, over rows with more.
  while (at + 1 < rows.length && width > 1 && rows[at]?.filled === 1 && (rows[at + 1]?.filled ?? 0) > 0) at++;
  const isHeader = (r: TopRow | undefined): r is TopRow =>
    r !== undefined &&
    r.words > 0 &&
    r.words + r.values >= Math.ceil(width / 2) &&
    (r.values === 0 || isSteps(grid, block, r));
  const first = rows[at];
  if (first === undefined || first.row >= block.bottom) return null;
  const [second, third] = [rows[at + 1], rows[at + 2]];
  const isOver = grid.merges.some(
    (m) => m.top === first.row && m.bottom === first.row && m.right > m.left && isIn(block, m.top, m.left),
  );
  if (
    second !== undefined &&
    third !== undefined &&
    second.row < block.bottom &&
    isHeader(second) &&
    third.values > 0
  ) {
    // Two rows of names: groups over names, by a merged cell or by gaps that the second row fills.
    const gaps = first.looks.some((l, i) => l === 'none' && second.looks[i] !== 'none');
    if ((isOver || gaps) && first.words > 0 && first.values === 0) return { top: first.row, rows: 2 };
  }
  if (!isHeader(first)) return null;
  // One column of texts over nothing but texts is a list and has no name.
  const body = rows.slice(at + 1);
  return width === 1 && body.every((r) => r.values === 0) ? null : { top: first.row, rows: 1 };
}

/** The names of the columns. A merged cell above names each column under it, two rows are joined. */
function namesOf(grid: Grid, range: Range, headerRows: number): string[] {
  const seen = new Map<string, number>();
  return Array.from({ length: range.right - range.left + 1 }, (_, i) => {
    const column = range.left + i;
    const parts: string[] = [];
    for (let row = range.top; row < range.top + headerRows; row++) {
      const merged = grid.merges.find((m) => isIn(m, row, column));
      // A cell that is merged downwards is said once.
      if (merged !== undefined && merged.top < row && merged.top >= range.top) continue;
      const cell = merged === undefined ? grid.find(row, column) : grid.find(merged.top, merged.left);
      const text = grid.shown(cell).replaceAll(/\s+/g, ' ').trim();
      if (text !== '' && parts.at(-1) !== text) parts.push(text);
    }
    const name = parts.length === 0 ? `Column ${letterOf(column)}` : parts.join(' ').slice(0, 200);
    const times = (seen.get(name.toLowerCase()) ?? 0) + 1;
    seen.set(name.toLowerCase(), times);
    return times === 1 ? name : `${name} (${times})`;
  });
}

const TOTAL =
  /^(?:grand\s|sub[\s-]?|zwischen|end|gesamt)?\s*(?:totals?|sum|summen?|gesamt|insgesamt|somme|totale|totaal|suma|razem|итого|всего|合計|小計|总计|总和)(?![\p{L}\p{N}])/iu;

/** The first word of a row, where a total has its name. */
function isNamedTotal(grid: Grid, at: number, range: Range): boolean {
  const [from, to] = grid.bounds(at);
  for (let cell = from; cell < to; cell++) {
    if (grid.columnOf(cell) < range.left || grid.columnOf(cell) > range.right) continue;
    const v = grid.value(cell);
    if (v.kind === 'text') return TOTAL.test(v.text.trim());
  }
  return false;
}

/** Adds up a column between two totals and over all rows. */
class Running {
  all: Decimal = ZERO;
  part: Decimal = ZERO;
  #size: Decimal = ZERO;
  count = 0;
  partCount = 0;
  /** 1, 2, 3, …: the numbers of the rows, of which the third is the sum of the others by chance. */
  isIndex = true;
  #last: Decimal | null = null;

  add(n: Decimal): void {
    this.isIndex &&= this.#last === null || format(add(n, { c: -this.#last.c, e: this.#last.e })) === '1';
    this.#last = n;
    this.all = add(this.all, n);
    this.part = add(this.part, n);
    this.#size = add(this.#size, magnitude(n));
    this.count++;
    this.partCount++;
  }
  isSum(n: Decimal): boolean {
    if (n.c === 0n) return false;
    const slack = slackOf(this.#size, this.count);
    return (
      (this.count > 1 && isClose(this.all, n, slack)) || (this.partCount > 0 && isClose(this.part, n, slack))
    );
  }
}

/**
 * The rows that look like a total: the last one by its name, by a formula or because it is the sum of those above, and
 * one in between when its name and its numbers say so (L45, rule 6).
 */
function totalRowsOf(table: Table): number[] {
  const { grid, rows, range } = table;
  const last = rows.length - 1;
  const isNamed = rows.map((at) => isNamedTotal(grid, at, range));
  const anyNamed = isNamed.includes(true);
  const numbers = columnsOf(table).filter(
    (c) => c.info.type === 'number' || (c.info.type === 'mixed' && c.fromText === 0),
  );
  // Most tables have no total. A quick look with numbers of the machine says so, and only then is it all that is done.
  if (!anyNamed && !numbers.some((c) => isNear(table, c)) && !hasAdding(table, last)) return [];
  const running = numbers.map(() => new Running());
  const found: number[] = [];
  rows.forEach((at, i) => {
    const isLast = i === last && i > 0;
    const named = isNamed[i] === true;
    const values = numbers.map((c) => {
      const v = c.value(grid.findIn(at, c.column));
      return v.kind === 'number' ? parse(v.text) : null;
    });
    const isSum =
      (named || isLast) &&
      values.some((n, k) => n !== null && running[k]?.isSum(n) === true && (named || !running[k].isIndex));
    if (isSum || (isLast && named) || ((named || isLast) && hasAdding(table, i))) {
      found.push(at);
      for (const r of running) [r.part, r.partCount] = [ZERO, 0];
      return;
    }
    values.forEach((n, k) => n !== null && running[k]?.add(n));
  });
  return found;
}
/** Whether the last value of a column could be the sum of the others. */
function isNear({ grid, rows }: Table, c: Column): boolean {
  let [sum, size, last] = [0, 0, 0];
  rows.forEach((at, i) => {
    const v = c.value(grid.findIn(at, c.column));
    const n = v.kind === 'number' ? Number(v.text) : 0;
    if (i === rows.length - 1) last = n;
    else [sum, size] = [sum + n, size + Math.abs(n)];
  });
  return last !== 0 && Math.abs(sum - last) <= 1e-6 * size;
}
const columnsOf = (t: Table): Column[] => t.names.map((_, i) => t.column(i));
/** Whether a row of the table holds a formula that adds up others. */
function hasAdding({ grid, rows, range }: Table, i: number): boolean {
  const at = rows[i];
  if (at === undefined || grid.formulas.size === 0) return false;
  for (let column = range.left; column <= range.right; column++)
    if (isAdding(grid.formulas.get(grid.findIn(at, column)) ?? '')) return true;
  return false;
}
/** A sum over a range; `B2*C2` is a figure of its own row. */
const isAdding = (formula: string): boolean =>
  /^SUBTOTAL\(/i.test(formula) ||
  (plainCall(formula)?.areas.some((a) => 'range' in a && a.range.bottom > a.range.top) ?? false);

const rowsIn = (grid: Grid, top: number, bottom: number, range: Range): number[] => {
  const rows: number[] = [];
  for (let at = grid.placeOf(top); at < grid.rows && grid.rowNumber(at) <= bottom; at++) {
    const [from, to] = grid.bounds(at);
    // A row that is empty between the edges of the table is none of its rows.
    if (to > from && grid.columnOf(to - 1) >= range.left && grid.columnOf(from) <= range.right) rows.push(at);
  }
  return rows;
};

function build(
  book: Book,
  o: Pick<Table, 'id' | 'grid' | 'range' | 'kind' | 'headerRows'> & {
    marked?: number;
    readings?: readonly Reading[];
  },
): Table {
  const { grid, range, headerRows, marked = 0 } = o;
  const names = namesOf(grid, range, headerRows);
  const body = rowsIn(grid, range.top + headerRows, range.bottom - marked, range);
  const known: Column[] = [];
  const table: Table = {
    ...{ id: o.id, grid, range, kind: o.kind, headerRows, names, rows: body },
    ...{ totals: 'none', totalRows: [] },
    column: (i) => (known[i] ??= read(i)),
  };
  for (const r of o.readings ?? []) if (indexOf(table, r.column) < 0) throw unknown(table, r.column);
  const read = (i: number): Column => {
    const column = range.left + i;
    const name = names[i] ?? '';
    const stated = o.readings?.find((r) => indexOf(table, r.column) === i);
    return inspect({
      ...{ grid, column, name, rows: body.length, isText: book.kind === 'csv' || book.kind === 'tsv' },
      cells: (call) => {
        for (const at of body) {
          const cell = grid.findIn(at, column);
          if (cell >= 0) call(cell);
        }
      },
      ...(stated === undefined ? {} : { stated }),
    });
  };
  if (marked > 0)
    return {
      ...table,
      totals: 'marked',
      totalRows: rowsIn(grid, range.bottom - marked + 1, range.bottom, range),
    };
  const totalRows = totalRowsOf(table);
  return totalRows.length === 0 ? table : { ...table, totals: 'maybe', totalRows };
}

const named = (book: Book, grid: Grid, t: NamedTable, readings: readonly Reading[] = []): Table =>
  build(book, {
    ...{
      id: t.name,
      grid,
      range: t.range,
      kind: 'named',
      headerRows: t.headerRows,
      marked: t.totalsRows,
      readings,
    },
  });

const tooWide = (r: Range): boolean => cellsOf(r) > LIMITS.rangeCells;

export interface Found {
  tables: Table[];
  /** Blocks with numbers that belong to no table, so that nobody takes the tables for all there is. */
  loose: Range[];
}

/** The blocks of a sheet that are tables, by their place and header. */
function foundIn(book: Book, grid: Grid): { ranges: { range: Range; headerRows: number }[]; loose: Range[] } {
  const own = book.tables.filter((t) => t.sheet === grid.name).map((t) => t.range);
  const [ranges, loose]: [{ range: Range; headerRows: number }[], Range[]] = [[], []];
  for (const block of blocksOf(grid, own)) {
    const header = headerOf(grid, block);
    if (header !== null) ranges.push({ range: { ...block, top: header.top }, headerRows: header.rows });
    else {
      let hasNumber = false;
      grid.each({ ...block, bottom: Math.min(block.bottom, block.top + 1000) }, (cell) => {
        hasNumber ||= grid.value(cell).kind === 'number';
      });
      if (hasNumber) loose.push(block);
    }
  }
  return { ranges, loose };
}
const idOf = (grid: Grid, range: Range): string => placeText(grid.name, rangeText(range));

export function tablesOf(book: Book, sheet: Sheet): Found {
  const { grid } = sheet;
  const found = foundIn(book, grid);
  return {
    tables: [
      ...book.tables.filter((t) => t.sheet === grid.name).map((t) => named(book, grid, t)),
      ...found.ranges.map((f) => build(book, { ...f, id: idOf(grid, f.range), grid, kind: 'found' })),
    ],
    loose: found.loose,
  };
}

/** The table that a question names: by its id from the map, or by a range of its own. */
export async function tableBy(book: Book, ref: TableRef, readings: readonly Reading[] = []): Promise<Table> {
  const missing = (id: string): Error =>
    wrong(`there is no table "${id}". Use an id from sheet.describe, or give {sheet, range, headerRows}`);
  if (typeof ref !== 'string') {
    const sheet = await book.sheet(ref.sheet);
    if (sheet === null) throw wrong(`there is no sheet "${ref.sheet}". ${sheetsText(book)}`);
    const asked = parseRange(ref.range.replaceAll('$', ''));
    if (asked === null) throw wrong(`"${ref.range}" is no range. Give one as A3:F120`);
    const { grid } = sheet;
    // Whole columns end where the cells do.
    const range = grid.used === null ? null : overlap(asked, { ...grid.used, top: 1, left: 1 });
    if (range === null || range.top + ref.headerRows > range.bottom)
      throw wrong(`${ref.range} holds no row of data`);
    if (tooWide(range))
      throw tooLarge(`the range has more than ${LIMITS.rangeCells} cells. Give a smaller one`);
    return build(book, {
      id: idOf(grid, range),
      grid,
      range,
      kind: 'found',
      headerRows: ref.headerRows,
      readings,
    });
  }
  const own = book.tables.find((t) => t.name.toLowerCase() === ref.toLowerCase());
  if (own !== undefined) {
    const sheet = await book.sheet(own.sheet);
    if (sheet !== null) return named(book, sheet.grid, own, readings);
  }
  const place = parsePlace(ref);
  const sheet = place === null ? null : await book.sheet(place.sheet);
  if (sheet === null) throw missing(ref);
  const { grid } = sheet;
  const f = foundIn(book, grid).ranges.find((x) => idOf(grid, x.range) === ref);
  if (f === undefined) throw missing(ref);
  return build(book, { ...f, id: ref, grid, kind: 'found', readings });
}

const sheetsText = (book: Book): string =>
  `The sheets are ${book.entries
    .slice(0, 20)
    .map((e) => `"${e.name}"`)
    .join(', ')}`;

/** The place of a column by its name, or by its letter when no column has that name. */
export function indexOf(t: Table, name: string): number {
  const exact = t.names.indexOf(name);
  if (exact >= 0) return exact;
  const low = name.trim().toLowerCase();
  const same = t.names.flatMap((n, i) => (n.trim().toLowerCase() === low ? [i] : []));
  if (same.length > 0) return same.length === 1 ? (same[0] ?? -1) : -1;
  const letter = /^[A-Za-z]{1,3}$/.test(name) ? columnOf(name) - t.range.left : -1;
  return letter >= 0 && letter < t.names.length ? letter : -1;
}
export const unknown = (t: Table, name: string): Error =>
  wrong(
    `${t.id} has no column "${name}". It has ${t.names
      .slice(0, 60)
      .map((n) => `"${n}"`)
      .join(', ')}`,
  );

export const infoOf = (t: Table): TableInfo => ({
  ...{ id: t.id, sheet: t.grid.name, range: rangeText(t.range), kind: t.kind, headerRows: t.headerRows },
  totals: t.totals,
  ...(t.totalRows.length === 0
    ? {}
    : {
        totalsRef: t.totalRows
          .slice(0, 20)
          .map((at) => rowText(t, at))
          .join(','),
      }),
  rows: t.rows.length,
  columns: columnsOf(t).map((c) => c.info),
});
/** One row of a table as a range. */
export function rowText(t: Table, at: number): string {
  const row = t.grid.rowNumber(at);
  return rangeText({ ...t.range, top: row, bottom: row });
}
