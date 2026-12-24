import { type Column, inspect } from './columns.ts';
import { dateText } from './dates.ts';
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
import { listed, plural } from './telling.ts';
import { signOf, totalsOf } from './totals.ts';
import type { Reading, TableInfo, TableRef } from './types.ts';
import type { SumCheck } from './xlsx/check.ts';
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
  /** The rows of data by their place in the grid. */
  rows: number[];
  totals: 'none' | 'marked' | 'maybe';
  /** The places of the rows that are totals, by the file or by their numbers. They are not among `rows`. */
  totalRows: number[];
  /** Rows of `rows` that look like a total without a proof. */
  maybeRows: number[];
  /** What was guessed or left out when the table was found, and what is known beside it. */
  doubts: string[];
  notes: string[];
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
  /** The row below may be a second one with names. */
  isUnsure: boolean;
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
  let isUnsure = false;
  if (
    second !== undefined &&
    third !== undefined &&
    second.row < block.bottom &&
    isHeader(second) &&
    third.values > 0
  ) {
    // Two rows of names: groups over names. A merged cell above says so, and so does a first row that names too little.
    // Else a record of words below a name that is missing looks the same.
    const gaps = first.looks.some((l, i) => l === 'none' && second.looks[i] !== 'none');
    if (first.words > 0 && first.values === 0 && (isOver || (gaps && !isHeader(first))))
      return { top: first.row, rows: 2, isUnsure };
    isUnsure = gaps;
  }
  if (!isHeader(first)) return null;
  // One column of texts over nothing but texts is a list and has no name.
  const body = rows.slice(at + 1);
  return width === 1 && body.every((r) => r.values === 0) ? null : { top: first.row, rows: 1, isUnsure };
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

const rowsIn = (grid: Grid, top: number, bottom: number, range: Range): number[] => {
  const rows: number[] = [];
  for (let at = grid.placeOf(top); at < grid.rows && grid.rowNumber(at) <= bottom; at++) {
    const [from, to] = grid.bounds(at);
    // A row that is empty between the edges of the table is none of its rows.
    if (to > from && grid.columnOf(to - 1) >= range.left && grid.columnOf(from) <= range.right) rows.push(at);
  }
  return rows;
};

type Made = Pick<Table, 'id' | 'grid' | 'range' | 'kind' | 'headerRows'> & {
  marked?: number;
  readings?: readonly Reading[];
  doubts?: readonly string[];
};
function build(book: Book, o: Made): Table {
  const { grid, range, headerRows, marked = 0 } = o;
  const names = namesOf(grid, range, headerRows);
  const isText = book.kind === 'csv' || book.kind === 'tsv';
  const over = (rows: readonly number[]): ((i: number) => Column) => {
    const known: Column[] = [];
    return (i) =>
      (known[i] ??= inspect({
        ...{ grid, column: range.left + i, name: names[i] ?? '', rows: rows.length, isText },
        cells: (call) => {
          for (const at of rows) {
            const cell = grid.findIn(at, range.left + i);
            if (cell >= 0) call(cell);
          }
        },
        stated: o.readings?.find((r) => indexOf({ names, range }, r.column) === i),
      }));
  };
  const body = rowsIn(grid, range.top + headerRows, range.bottom - marked, range);
  const all = over(body);
  const table = { id: o.id, grid, range, kind: o.kind, headerRows, names };
  for (const r of o.readings ?? []) if (indexOf(table, r.column) < 0) throw unknown(table, r.column);
  const { proven, maybe, named } = totalsOf({ grid, range, rows: body, names, column: all });
  const without = new Set(proven);
  const rows = proven.length === 0 ? body : body.filter((at) => !without.has(at));
  const totalRows = [...proven, ...rowsIn(grid, range.bottom - marked + 1, range.bottom, range)];
  const uneven = body.filter((at) => grid.uneven.has(grid.rowNumber(at))).length;
  return {
    ...{ ...table, rows, totalRows, maybeRows: maybe },
    totals: maybe.length > 0 ? 'maybe' : totalRows.length > 0 ? 'marked' : 'none',
    // What a total says in a column of days is no part of what the column holds.
    column: proven.length === 0 ? all : over(rows),
    doubts: [
      ...(o.doubts ?? []),
      ...(uneven === 0
        ? []
        : [
            `${plural(uneven, 'line has', 'lines have')} more or fewer fields than the others, so a value there can stand under a wrong name.`,
          ]),
    ],
    notes:
      named.length === 0
        ? []
        : [
            `${plural(named.length, 'row')} with "total" in a longer name ${named.length === 1 ? 'is' : 'are'} the sum of nothing here and count${named.length === 1 ? 's' : ''} as data: ${rowsText({ grid, range }, named)}.`,
          ],
  };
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
interface Place {
  range: Range;
  headerRows: number;
  doubts: string[];
}

/** The blocks of a sheet that are tables, by their place and header. */
function foundIn(book: Book, grid: Grid): { ranges: Place[]; loose: Range[] } {
  const own = book.tables.filter((t) => t.sheet === grid.name).map((t) => t.range);
  const blocks = blocksOf(grid, own).map((block) => ({ block, header: headerOf(grid, block) }));
  const ranges: Place[] = [];
  const isMore = new Set<Range>();
  blocks.forEach(({ block, header }, i) => {
    if (header === null || isMore.has(block)) return;
    const range = { ...block, top: header.top };
    const names = rowTexts(grid, range, header.top + header.rows - 1);
    const below = continued(grid, range, names, blocks.slice(i + 1));
    for (const b of below) isMore.add(b);
    const rows = below.reduce((n, b) => n + rowsIn(grid, b.top, b.bottom, b).length, 0);
    ranges.push({
      ...{ range, headerRows: header.rows },
      doubts: [
        ...(header.isUnsure
          ? [
              `1 row, ${rowsText({ grid, range }, [grid.placeOf(header.top + 1)])}, may be a second row of names. It counts as data; give {sheet, range, headerRows: 2} if it is one.`,
            ]
          : []),
        ...(below.length === 0
          ? []
          : [
              `${plural(rows, 'row')} below a blank row ${rows === 1 ? 'goes' : 'go'} on in the same columns and ${rows === 1 ? 'is' : 'are'} not in this table: ${listed(below.map(rangeText))}. Give {sheet, range, headerRows} to take all.`,
            ]),
      ],
    });
  });
  const loose = blocks.flatMap(({ block, header }) => {
    if (header !== null || isMore.has(block)) return [];
    let hasNumber = false;
    grid.each({ ...block, bottom: Math.min(block.bottom, block.top + 1000) }, (cell) => {
      hasNumber ||= grid.value(cell).kind === 'number';
    });
    return hasNumber ? [block] : [];
  });
  return { ranges, loose };
}
const rowTexts = (grid: Grid, range: Range, row: number): string =>
  topRow(grid, range, row).texts.join('\u0000').toLowerCase();

/** The blocks below a table that go on with it: in its columns, and without names that are surely names. */
function continued(
  grid: Grid,
  range: Range,
  names: string,
  below: readonly { block: Range; header: Header | null }[],
): Range[] {
  const out: Range[] = [];
  for (const { block, header } of below) {
    if (block.top <= range.bottom || block.left > range.right || block.right < range.left) continue;
    if (block.left < range.left || block.right > range.right) break;
    const rows = Array.from({ length: Math.min(TOP_ROWS, block.bottom - block.top + 1) }, (_, i) =>
      topRow(grid, block, block.top + i),
    );
    const hasValues = rows.some((r) => r.values > 0);
    const isAgain = header !== null && rowTexts(grid, { ...range, top: header.top }, header.top) === names;
    // Names over values are the names of another table.
    if (header !== null && hasValues && !isAgain) break;
    const isTotal =
      block.top === block.bottom && rows[0]?.texts.some((text) => signOf(text)?.isSure === true) === true;
    const isNarrow = (block.right - block.left + 1) * 2 < range.right - range.left + 1;
    // A total or a remark under a table is no row of it.
    if (isTotal || (isNarrow && !hasValues)) continue;
    out.push(block);
  }
  return out;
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

/**
 * The table that a question names: by its id from the map, or by a range of its own. Its sums are checked first, because
 * a total is known by what it adds up.
 */
export async function tableBy(
  book: Book,
  ref: TableRef,
  check: SumCheck,
  readings: readonly Reading[] = [],
): Promise<Table> {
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
    await check.check(grid, range);
    const { headerRows } = ref;
    return build(book, { id: idOf(grid, range), grid, range, kind: 'found', headerRows, readings });
  }
  const own = book.tables.find((t) => t.name.toLowerCase() === ref.toLowerCase());
  if (own !== undefined) {
    const sheet = await book.sheet(own.sheet);
    if (sheet !== null) {
      await check.check(sheet.grid, own.range);
      return named(book, sheet.grid, own, readings);
    }
  }
  const place = parsePlace(ref);
  const sheet = place === null ? null : await book.sheet(place.sheet);
  if (sheet === null) throw missing(ref);
  const { grid } = sheet;
  const f = foundIn(book, grid).ranges.find((x) => idOf(grid, x.range) === ref);
  if (f === undefined) throw missing(ref);
  await check.check(grid, f.range);
  return build(book, { ...f, id: ref, grid, kind: 'found', readings });
}

const sheetsText = (book: Book): string =>
  `The sheets are ${book.entries
    .slice(0, 20)
    .map((e) => `"${e.name}"`)
    .join(', ')}`;

/** The place of a column by its name, or by its letter when no column has that name. */
export function indexOf(t: Pick<Table, 'names' | 'range'>, name: string): number {
  const exact = t.names.indexOf(name);
  if (exact >= 0) return exact;
  const low = name.trim().toLowerCase();
  const same = t.names.flatMap((n, i) => (n.trim().toLowerCase() === low ? [i] : []));
  if (same.length > 0) return same.length === 1 ? (same[0] ?? -1) : -1;
  const letter = /^[A-Za-z]{1,3}$/.test(name) ? columnOf(name) - t.range.left : -1;
  return letter >= 0 && letter < t.names.length ? letter : -1;
}
export const unknown = (t: Pick<Table, 'id' | 'names'>, name: string): Error =>
  wrong(
    `${t.id} has no column "${name}". It has ${t.names
      .slice(0, 60)
      .map((n) => `"${n}"`)
      .join(', ')}`,
  );

const infoRows = (t: Table): readonly number[] => (t.totals === 'maybe' ? t.maybeRows : t.totalRows);
const columnsOf = (t: Table): Column[] => t.names.map((_, i) => t.column(i));
export const infoOf = (t: Table): TableInfo => ({
  ...{ id: t.id, sheet: t.grid.name, range: rangeText(t.range), kind: t.kind, headerRows: t.headerRows },
  totals: t.totals,
  // In the maybe case the open ones: they are what a question has to settle.
  ...(t.totals === 'none' ? {} : { totalsRef: rowsText(t, infoRows(t), 20, ',') }),
  rows: t.rows.length,
  columns: columnsOf(t).map((c) => c.info),
});
/** One row of a table as a range. */
export function rowText(t: Pick<Table, 'grid' | 'range'>, at: number): string {
  const row = t.grid.rowNumber(at);
  return rangeText({ ...t.range, top: row, bottom: row });
}
/** The first of some rows, and how many more there are. */
export function rowsText(
  t: Pick<Table, 'grid' | 'range'>,
  rows: readonly number[],
  most = 5,
  mark = ', ',
): string {
  const more = rows.length - most;
  const first = rows.slice(0, most).map((at) => rowText(t, at));
  return `${first.join(mark)}${more > 0 ? ` and ${more} more` : ''}`;
}
