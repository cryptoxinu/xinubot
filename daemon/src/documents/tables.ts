import { type AsideKind, asidesOf, isPlaceholder, lookOf, type Look } from './asides.ts';
import { type Column, inspect } from './columns.ts';
import { dateText } from './dates.ts';
import type { Grid } from './grid.ts';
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
import { plural } from './telling.ts';
import { type Totals, totalsOf } from './totals.ts';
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
  /** The rows of data by their place in the grid, with those of which that is not sure (`unsure`). */
  rows: number[];
  totals: 'none' | 'marked' | 'maybe';
  /** The places of the rows that are totals, by the file or by their numbers. They are not among `rows`. */
  totalRows: number[];
  /** Rows of `rows` that look like a total without a proof. */
  maybeRows: number[];
  /** Rows of `rows` that may be no data, and what is more likely of them. */
  unsure: Unsure[];
  /** Totals of a kind that comes again and again. Who asks for one kind, or for each apart, counts nothing twice. */
  kinds: ReadonlySet<number>;
  /** The columns, from 0, in which a total says what it is, by its row. */
  signs: ReadonlyMap<number, readonly number[]>;
  /** Whether a row looks like a total by its words or by a name that is missing, and not by its numbers alone. */
  isSaid: Totals['isSaid'];
  /** The rows that can be the sum of others of their group in an answer, and whether that is likely. */
  among: Totals['among'];
  /** Rows of an answer that equal some rows beside them, by any name, and what a row is called. */
  beside: Totals['beside'];
  wide: Totals['wide'];
  nameOf: Totals['nameOf'];
  /** Rows among those of the table that are surely no data, as units below the names. They are not among `rows`. */
  asides: ReadonlyMap<AsideKind, readonly number[]>;
  /** Rows that go on below a blank row, or below the end of a named table. Their data is among `rows`. */
  below: Range[];
  /** What was guessed when the table was found and can change every answer. */
  doubts: string[];
  notes: string[];
  /** What the column at this place holds. All of its cells are read when it is asked for first. */
  column(i: number): Column;
}

/** Rows of one kind that may be no data. */
export interface Unsure {
  kind: AsideKind | 'total' | 'below';
  /** Places in the grid, from the top to the bottom. */
  rows: number[];
  /** It is more likely that they are none, so an answer goes without them unless the question says otherwise. */
  isOut: boolean;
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
    // Two rows of names: groups over names. A merged cell above says so, and so does a first row that names too little.
    // Else a record of words below a name that is missing looks the same.
    const gaps = first.looks.some((l, i) => l === 'none' && second.looks[i] !== 'none');
    if (first.words > 0 && first.values === 0 && (isOver || (gaps && !isHeader(first))))
      return { top: first.row, rows: 2 };
  }
  if (!isHeader(first)) {
    // Lines about an account right above the names: each fills less than half of the columns.
    const names = rows.findIndex((r, i) => i > at && r.filled * 2 > width);
    const below = rows[names + 1];
    const own = names < 0 ? undefined : rows[names];
    return isHeader(own) && own.filled === width && below !== undefined && below.values > 0
      ? { top: own.row, rows: 1 }
      : null;
  }
  // One column of texts over nothing but texts is a list and has no name.
  const body = rows.slice(at + 1);
  return width === 1 && body.every((r) => r.values === 0) ? null : { top: first.row, rows: 1 };
}

/** The names of the columns. A merged cell above names each column under it, two rows are joined. */
function namesOf(grid: Grid, range: Range, headerRows: number): string[] {
  const written = Array.from({ length: range.right - range.left + 1 }, (_, i) => {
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
    return parts.length === 0 ? `Column ${letterOf(column)}` : parts.join(' ').slice(0, 200).trim();
  });
  return withNumbers(written);
}

/** The second of two equal names gets a number, one that no other column has as its name. */
function withNumbers(names: readonly string[]): string[] {
  const taken = new Set(names.map((n) => n.toLowerCase()));
  const last = new Map<string, number>();
  return names.map((name) => {
    const low = name.toLowerCase();
    let n = (last.get(low) ?? 0) + 1;
    while (n > 1 && taken.has(`${low} (${n})`)) n++;
    last.set(low, n);
    return n === 1 ? name : `${name} (${n})`;
  });
}

/** Whether a row has a cell between the edges. */
function isInside(grid: Grid, at: number, { left, right }: Range): boolean {
  const [from, end] = grid.bounds(at);
  let [low, high] = [from, end];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (grid.columnOf(middle) < left) low = middle + 1;
    else high = middle;
  }
  return low < end && grid.columnOf(low) <= right;
}
const rowsIn = (grid: Grid, top: number, bottom: number, range: Range): number[] => {
  const rows: number[] = [];
  for (let at = grid.placeOf(top); at < grid.rows && grid.rowNumber(at) <= bottom; at++) {
    // A row that is empty between the edges of the table is none of its rows.
    if (isInside(grid, at, range)) rows.push(at);
  }
  return rows;
};

/** So many rows say how the amounts of a table are written. */
const ROWS_FOR_COMMAS = 500;
/** Whether its texts have amounts that are one with a comma before the fraction alone, and none with a point there. */
function writesCommas(grid: Grid, range: Range, rows: readonly number[]): boolean {
  let commas = 0;
  for (const at of rows.slice(0, ROWS_FOR_COMMAS))
    for (let column = range.left; column <= range.right; column++) {
      const text = grid.textOf(grid.findIn(at, column)) ?? '';
      const n = numberText(text);
      if (n === null) continue;
      if (n.comma === null) return false;
      if (n.point === null) commas++;
    }
  return commas > 0;
}

type Made = Pick<Table, 'id' | 'grid' | 'range' | 'kind' | 'headerRows'> & {
  marked?: number;
  readings?: readonly Reading[];
  below?: readonly Range[];
  /** The question itself says which rows are those of the table. */
  isStated?: boolean;
  isKept?: boolean;
};
function build(book: Book, o: Made): Table {
  const { grid, range, headerRows, marked = 0 } = o;
  const names = namesOf(grid, range, headerRows);
  const isText = book.kind === 'csv' || book.kind === 'tsv';
  const over = (rows: readonly number[]): ((i: number) => Column) => {
    const known: Column[] = [];
    let hasCommas: boolean | undefined;
    return (i) =>
      (known[i] ??= inspect({
        ...{
          grid,
          column: range.left + i,
          name: names[i] ?? '',
          rows: rows.length,
          isText,
          today: book.today,
        },
        hasCommas: () => (hasCommas ??= writesCommas(grid, range, rows)),
        cells: (call) => {
          for (const at of rows) {
            const cell = grid.findIn(at, range.left + i);
            if (cell >= 0) call(cell);
          }
        },
        stated: o.readings?.find((r) => indexOf({ names, range }, r.column) === i),
      }));
  };
  const { below = [] } = o;
  const isBelow = (at: number): boolean => grid.rowNumber(at) > range.bottom;
  const all = [
    ...rowsIn(grid, range.top + headerRows, range.bottom - marked, range),
    ...below.flatMap((b) => rowsIn(grid, b.top, b.bottom, range)),
  ];
  const asides = asidesOf(grid, range, headerRows, all);
  const unsure: Unsure[] = o.isStated === true ? [] : asides.unsure;
  const aside = new Set([...asides.out.values()].flat());
  const body = aside.size === 0 ? all : all.filter((at) => !aside.has(at));
  const table = { id: o.id, grid, range, kind: o.kind, headerRows, names };
  for (const r of o.readings ?? []) if (indexOf(table, r.column) < 0) throw unknown(table, r.column);
  const without = (rows: readonly number[], of: readonly number[]): readonly number[] => {
    const set = new Set(of);
    return set.size === 0 ? rows : rows.filter((at) => !set.has(at));
  };
  // Whatever is no record is no part of a sum either.
  const records = without(
    body,
    unsure.flatMap((u) => (u.isOut ? u.rows : [])),
  );
  const first = over(records);
  const { proven, likely, maybe, named, kinds, signs, ...of } = totalsOf({
    grid,
    range,
    rows: records,
    names,
    column: first,
    isKept: o.isKept === true,
  });
  const rows = [...without(body, proven)];
  const totalRows = [...proven, ...rowsIn(grid, range.bottom - marked + 1, range.bottom, range)];
  const maybeRows = [...likely, ...maybe].sort((a, b) => a - b);
  // What a total says in a column of days is no part of what the column holds.
  const sure = proven.length + likely.length === 0 ? records : without(records, [...proven, ...likely]);
  const more = without(sure.filter(isBelow), maybe);
  if (likely.length > 0) unsure.push({ kind: 'total', rows: likely, isOut: true });
  if (maybe.length > 0) unsure.push({ kind: 'total', rows: maybe, isOut: false });
  if (more.length > 0) unsure.push({ kind: 'below', rows: [...more], isOut: false });
  return {
    ...{
      ...table,
      rows,
      totalRows,
      maybeRows,
      unsure,
      signs,
      ...{ isSaid: of.isSaid, among: of.among, beside: of.beside, wide: of.wide, nameOf: of.nameOf },
      asides: asides.out,
      below: [...below],
    },
    kinds: new Set(kinds),
    totals: maybeRows.length > 0 ? 'maybe' : totalRows.length > 0 ? 'marked' : 'none',
    column: sure === records ? first : over(sure),
    doubts: isHeaderless(grid, table, records, first)
      ? [
          `1 row, ${rowText({ grid, range }, grid.placeOf(range.top))}, was taken for the names of the columns, and its words come again below. If it is a record, give {sheet, range, headerRows: 0}.`,
        ]
      : [],
    notes: [
      ...[...asides.out].map(
        ([kind, rows]) =>
          `${plural(rows.length, 'row')} left out: ${rowsText({ grid, range }, rows)}. ${IS[kind](rows.length)}.`,
      ),
      ...(named.length === 0
        ? []
        : [
            `${plural(named.length, 'row')} with "total" in a longer name ${named.length === 1 ? 'is' : 'are'} the sum of nothing here and count${named.length === 1 ? 's' : ''} as data: ${rowsText({ grid, range }, named)}.`,
          ]),
    ],
  };
}
const is = (one: string, many: string) => (n: number) => (n === 1 ? `It ${one}` : `They ${many}`);
/** What rows that are no data are, as a sentence. */
export const IS: Record<AsideKind, (n: number) => string> = {
  units: is('says what the columns count', 'say what the columns count'),
  names: is('repeats the names of the columns', 'repeat the names of the columns'),
  remark: is('is a remark below the table', 'are remarks below the table'),
  heading: is('is a heading over a part of the rows', 'are headings over parts of the rows'),
  line: is('is a line of signs', 'are lines of signs'),
  balance: is('states a balance and no movement', 'state a balance and no movement'),
};
/** With texts alone nothing tells names from a first record, but that its words come again. */
function isHeaderless(
  grid: Grid,
  t: { names: readonly string[]; range: Range; headerRows: number },
  rows: readonly number[],
  column: (i: number) => Column,
): boolean {
  if (t.headerRows !== 1 || rows.length < 2 || t.names.some((_, i) => column(i).info.type !== 'text'))
    return false;
  return t.names.some((name, i) => {
    const own = name.trim().toLowerCase();
    return rows.some(
      (at) =>
        grid
          .textOf(grid.findIn(at, t.range.left + i))
          ?.trim()
          .toLowerCase() === own,
    );
  });
}

/** How a question wants the table read: `isKept`, that every total counts. */
interface How {
  readings?: readonly Reading[];
  isKept?: boolean;
}
const named = (
  book: Book,
  grid: Grid,
  t: NamedTable,
  below: readonly Range[],
  { readings = [], isKept = false }: How = {},
): Table =>
  build(book, {
    ...{
      below,
      id: t.name,
      grid,
      range: t.range,
      kind: 'named',
      headerRows: t.headerRows,
      marked: t.totalsRows,
      readings,
      isKept,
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
  below: Range[];
}

/** The blocks of a sheet that are tables, by their place and header, and what lies below each named table. */
function foundIn(
  book: Book,
  grid: Grid,
): { ranges: Place[]; loose: Range[]; belowNamed: Map<string, Range[]> } {
  const own = book.tables.filter((t) => t.sheet === grid.name);
  const blocks = blocksOf(
    grid,
    own.map((t) => t.range),
  ).map((block) => ({ block, header: headerOf(grid, block) }));
  const ranges: Place[] = [];
  const isMore = new Set<Range>();
  /** The rows that go on below, without names that come again. */
  const goesOn = (range: Range, headerRow: number, all: typeof blocks): Range[] => {
    const { more, seen } = continued(grid, range, headerRow, all);
    for (const b of seen) isMore.add(b);
    return more;
  };
  const belowNamed = new Map(
    own.map((t) => [
      t.name,
      t.headerRows === 0 ? [] : goesOn(t.range, t.range.top + t.headerRows - 1, blocks),
    ]),
  );
  blocks.forEach(({ block, header }, i) => {
    if (header === null || isMore.has(block)) return;
    const range = { ...block, top: header.top };
    const below = goesOn(range, header.top + header.rows - 1, blocks.slice(i + 1));
    ranges.push({ range, headerRows: header.rows, below });
  });
  const loose = blocks.flatMap(({ block, header }) => {
    if (header !== null || isMore.has(block)) return [];
    let hasNumber = false;
    grid.each({ ...block, bottom: Math.min(block.bottom, block.top + 1000) }, (cell) => {
      hasNumber ||= grid.value(cell).kind === 'number';
    });
    return hasNumber ? [block] : [];
  });
  return { ranges, loose, belowNamed };
}

/**
 * The blocks below a table that go on with it: in its columns, and without names that are surely names. `seen`: those
 * that belong to it in any way, a remark too.
 */
function continued(
  grid: Grid,
  range: Range,
  headerRow: number,
  below: readonly { block: Range; header: Header | null }[],
): { more: Range[]; seen: Range[] } {
  const [more, seen]: [Range[], Range[]] = [[], []];
  const names = topRow(grid, range, headerRow).texts.map((t) => t.toLowerCase());
  for (const { block, header } of below) {
    if (block.top <= range.bottom || block.left > range.right || block.right < range.left) continue;
    if (block.left < range.left || block.right > range.right) break;
    const rows = Array.from({ length: Math.min(TOP_ROWS, block.bottom - block.top + 1) }, (_, i) =>
      topRow(grid, block, block.top + i),
    );
    const hasValues = rows.some((r) => r.values > 0);
    // One text alone under a table of several columns is a remark and no row of it.
    if (!hasValues && block.left === block.right && range.right > range.left) {
      seen.push(block);
      continue;
    }
    const top = header === null ? null : topRow(grid, { ...range, top: header.top }, header.top);
    const isAgain = top !== null && top.texts.every((t, i) => t.toLowerCase() === names[i]);
    // Names over values are the names of another table, unless they look like a record.
    if (
      header !== null &&
      top !== null &&
      hasValues &&
      !isAgain &&
      !isRecord(grid, range, headerRow, header, top, names)
    )
      break;
    seen.push(block);
    const from = isAgain && header !== null ? header.top + header.rows : block.top;
    if (from <= block.bottom) more.push({ ...block, top: from });
  }
  return { more: apart(more), seen };
}
/** Blocks side by side, with an empty column between them, are the same rows, and each row counts once. */
function apart(blocks: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const b of blocks.toSorted((x, y) => x.top - y.top)) {
    const last = out.at(-1);
    if (last === undefined || b.top > last.bottom) out.push({ ...b });
    else
      Object.assign(last, {
        left: Math.min(last.left, b.left),
        right: Math.max(last.right, b.right),
        bottom: Math.max(last.bottom, b.bottom),
      });
  }
  return out;
}
/** Whether the words at the top of a block are rather a record of the table above it than names of their own. */
function isRecord(
  grid: Grid,
  range: Range,
  headerRow: number,
  header: Header,
  top: TopRow,
  names: readonly string[],
): boolean {
  const words = top.texts.map((t) => t.toLowerCase());
  if (header.rows > 1 || words.some((w, i) => w !== '' && w === names[i])) return false;
  if (top.texts.some((t) => isPlaceholder(t))) return true;
  // A word that stands in the same column of the table, as the name of a region.
  for (let row = headerRow + 1; row <= Math.min(range.bottom, headerRow + 1000); row++)
    for (let i = 0; i < words.length; i++) {
      const cell = words[i] === '' ? -1 : grid.find(row, range.left + i);
      if (cell >= 0 && grid.textOf(cell)?.trim().toLowerCase() === words[i]) return true;
    }
  // Names are written as the names above are.
  const isBig = (t: string): boolean => /^\P{L}*\p{Lu}/u.test(t);
  const own = topRow(grid, range, headerRow).texts.filter((t) => /\p{L}/u.test(t));
  return own.every(isBig) && !top.texts.filter((t) => t !== '').every((t) => isBig(t) && t.length > 1);
}
const idOf = (grid: Grid, range: Range): string => placeText(grid.name, rangeText(range));

export function tablesOf(book: Book, sheet: Sheet): Found {
  const { grid } = sheet;
  const found = foundIn(book, grid);
  return {
    tables: [
      ...book.tables
        .filter((t) => t.sheet === grid.name)
        .map((t) => named(book, grid, t, found.belowNamed.get(t.name) ?? [])),
      ...found.ranges.map((f) => build(book, { ...f, id: idOf(grid, f.range), grid, kind: 'found' })),
    ],
    loose: found.loose,
  };
}

/**
 * The table that a question names: by its id from the map, or by a range of its own. Its sums are checked first, because
 * a total is known by what it adds up.
 */
export async function tableBy(book: Book, ref: TableRef, check: SumCheck, how: How = {}): Promise<Table> {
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
    return build(book, {
      id: idOf(grid, range),
      grid,
      range,
      kind: 'found',
      headerRows,
      ...how,
      isStated: true,
    });
  }
  const own = book.tables.find((t) => t.name.toLowerCase() === ref.toLowerCase());
  if (own !== undefined) {
    const sheet = await book.sheet(own.sheet);
    if (sheet !== null) {
      const below = foundIn(book, sheet.grid).belowNamed.get(own.name) ?? [];
      await check.check(sheet.grid, spanOf(own.range, below));
      return named(book, sheet.grid, own, below, how);
    }
  }
  const place = parsePlace(ref);
  const sheet = place === null ? null : await book.sheet(place.sheet);
  if (sheet === null) throw missing(ref);
  const { grid } = sheet;
  const f = foundIn(book, grid).ranges.find((x) => idOf(grid, x.range) === ref);
  if (f === undefined) throw missing(ref);
  await check.check(grid, spanOf(f.range, f.below));
  return build(book, { ...f, id: ref, grid, kind: 'found', ...how });
}

/** A table with what goes on below it. */
export const spanOf = (range: Range, below: readonly Range[]): Range => ({
  ...range,
  bottom: Math.max(range.bottom, ...below.map((b) => b.bottom)),
});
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

const WHAT: Record<AsideKind, [one: string, many: string]> = {
  units: ['a row of units', 'rows of units'],
  names: ['a second row of names', 'more rows of names'],
  remark: ['a remark below the table', 'remarks below the table'],
  heading: ['a heading over a part of the rows', 'headings over parts of the rows'],
  line: ['a line', 'lines'],
  balance: ['a balance', 'balances'],
};
/** What rows can be that are not surely data, and what was done with them. */
export function unsureText(t: Pick<Table, 'grid' | 'range' | 'kind'>, u: Unsure): string {
  const isOne = u.rows.length === 1;
  const [n, was] = [plural(u.rows.length, 'row'), isOne ? 'was' : 'were'];
  const done = `${was} ${u.isOut ? 'left out' : 'counted'}: ${rowsText(t, u.rows)}.`;
  switch (u.kind) {
    case 'total':
      return u.isOut
        ? `${n} ${isOne ? 'looks like a total' : 'look like totals'} of other rows and ${done}`
        : `${n} can be a sum of others and ${done}`;
    case 'below':
      return `${n} below ${t.kind === 'named' ? 'the end of the named table' : 'a blank row'} ${done}`;
    case 'units':
    case 'names':
    case 'remark':
    case 'heading':
    case 'line':
    case 'balance':
      return `${n} can be ${WHAT[u.kind][isOne ? 0 : 1]} and no data, and ${done}`;
  }
}
