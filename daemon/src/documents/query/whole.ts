import { unitIn } from '../columns.ts';
import { currencyOf } from '../formats.ts';
import { type Grid, plain } from '../grid.ts';
import { wrong } from '../limits.ts';
import { rangeText } from '../refs.ts';
import { type Table, rowsText, tableBy, tablesOf } from '../tables.ts';
import { plural } from '../telling.ts';
import type { CellValue, Status, TableRef } from '../types.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';

/** A cell for code, not for a model: whole, with what it counts and how sure it is. */
export interface WholeCell {
  value: CellValue;
  shown: string;
  unit?: string;
  status: Status;
}
export interface WholeTable {
  id: string;
  columns: string[];
  /** `line`: the number of the row in its sheet, or of the record in a text. */
  rows: { line: number; cells: WholeCell[] }[];
  /** The totals of the table, which are no data. */
  leftOut: number;
  /** Only with `names`: what stands above and below the table, as the account and the day of an export. */
  around?: { line: number; cells: WholeCell[] }[];
  notes: string[];
}
export interface WholeArgs {
  table?: TableRef;
  /**
   * What the columns can be called. An export has lines above its table and below it, so the table begins at the row that
   * holds the most of these names. With them no row is left out as a total: the caller knows the table and says so itself.
   */
  names?: string[];
  /**
   * The table that was read before from this sheet, with these columns: lines were added since, so its range is another.
   * Of several the one with the most of these columns.
   */
  like?: { sheet: string; columns: string[] };
  /** More rows than this are refused, as a part of them would look like all. */
  most: number;
}

/** The name of a column without its case, its signs and what it counts: `Amount (EUR)` is `amount`. */
export function plainName(text: string): string {
  const own = text
    .trim()
    .replace(
      /\s*[([]([^()[\]]{1,12})[)\]]\s*$|\s+in\s+(\S{1,4})\s*$/iu,
      (all: string, a?: string, b?: string) => (currencyOf(a ?? b ?? '') === null ? all : ''),
    );
  return own
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** The rows at the top of a sheet among which the names of an export stand. */
const TOP_ROWS = 60;
const MOST_AROUND = 100;
/** From so many known names on a row is one of names, and no line that says one thing. */
const FEWEST = 2;

/** The row with the most of these names, and all that lies under it. Null when no row has some of them. */
async function tableUnder(book: Book, names: readonly string[]): Promise<TableRef | null> {
  const known = new Set(names.map(plainName));
  const found: { grid: Grid; at: number; hits: number }[] = [];
  for (const { name } of book.entries) {
    const grid = (await book.sheet(name))?.grid;
    for (let at = 0; grid !== undefined && at < Math.min(grid.rows, TOP_ROWS); at++) {
      const hits = new Set(filledIn(grid, at).flatMap((c) => (known.has(c.name) ? [c.name] : []))).size;
      if (hits >= FEWEST) found.push({ grid, at, hits });
    }
  }
  const most = Math.max(0, ...found.map((f) => f.hits));
  const [first, ...others] = found.filter((f) => f.hits === most);
  if (first === undefined) return null;
  const { grid, at } = first;
  const head = filledIn(grid, at);
  const [left, right] = [head[0]?.column ?? 1, head.at(-1)?.column ?? 1];
  let bottom = at;
  let isOver = false;
  for (let i = at + 1; i < grid.rows; i++) {
    isOver ||= grid.rowNumber(i) > grid.rowNumber(i - 1) + 1;
    const own = filledIn(grid, i).filter((c) => c.column >= left && c.column <= right);
    // Behind a blank row only what is as full as a record goes on with the table. A word and its figure do not.
    const isFull = own.length === head.length || own.length > Math.max(2, head.length / 2);
    if (!isOver || isFull) bottom = i;
  }
  if (others.length > 0)
    throw wrong(
      `several tables here have such names: ${[first, ...others]
        .map((f) => `row ${f.grid.rowNumber(f.at)} of ${f.grid.name}`)
        .join(', ')}. Say which one, with {sheet, range, headerRows}`,
    );
  const range = { top: grid.rowNumber(at), bottom: grid.rowNumber(bottom), left, right };
  return { sheet: grid.name, range: rangeText(range), headerRows: 1 };
}
const filledIn = (grid: Grid, at: number): { column: number; name: string }[] => {
  const [from, to] = grid.bounds(at);
  return Array.from({ length: to - from }, (_, i) => ({
    column: grid.columnOf(from + i),
    name: plainName(grid.shown(from + i)),
  })).filter((c) => c.name !== '');
};

/** What stands around the table on its sheet, nearest to the top first. */
function aroundOf(t: Table): { line: number; cells: WholeCell[] }[] {
  const { grid, range } = t;
  const own = new Set([...t.rows, ...t.totalRows]);
  const out: { line: number; cells: WholeCell[] }[] = [];
  for (let at = 0; at < grid.rows && out.length < MOST_AROUND; at++) {
    const line = grid.rowNumber(at);
    if (own.has(at) || (line >= range.top && line < range.top + t.headerRows)) continue;
    const [from, to] = grid.bounds(at);
    const cells = Array.from({ length: Math.min(to - from, 20) }, (_, i): WholeCell => {
      const v = grid.value(from + i);
      return {
        ...{ value: plain(v), shown: grid.shown(from + i).slice(0, 200), status: grid.status(from + i) },
        ...(v.unit === undefined ? {} : { unit: v.unit }),
      };
    });
    out.push({ line, cells });
  }
  return out;
}

/** The id of the table that a sheet has now in the place of an earlier one. */
async function tableLike(book: Book, like: NonNullable<WholeArgs['like']>): Promise<string> {
  // The only sheet of a file is meant by whatever name.
  const [only, ...more] = book.entries;
  const sheet = await book.sheet(more.length === 0 && only !== undefined ? only.name : like.sheet);
  if (sheet === null) throw wrong(`there is no sheet "${like.sheet}" any more`);
  const known = new Set(like.columns.map(plainName));
  const [best] = tablesOf(book, sheet)
    .tables.map((t) => ({ id: t.id, hits: t.names.filter((n) => known.has(plainName(n))).length }))
    .sort((a, b) => b.hits - a.hits);
  if (best === undefined) throw wrong('there is no table in this sheet any more');
  return best.id;
}

/** The one table that is meant. With several, somebody has to say which. */
async function theTable(book: Book, { table: given, names, like }: WholeArgs): Promise<Table> {
  const check = new SumCheck(book);
  if (like !== undefined) return tableBy(book, await tableLike(book, like), check);
  const ref = given ?? (names === undefined ? null : await tableUnder(book, names));
  if (ref !== null) return tableBy(book, ref, check);
  const ids: string[] = [];
  for (const { name } of book.entries) {
    const sheet = await book.sheet(name);
    if (sheet !== null) ids.push(...tablesOf(book, sheet).tables.map((t) => t.id));
  }
  const [only] = ids;
  if (only === undefined) throw wrong('there is no table in this file. Give {sheet, range, headerRows}');
  if (ids.length > 1)
    throw wrong(
      `there are ${ids.length} tables: ${ids
        .slice(0, 20)
        .map((id) => `"${id}"`)
        .join(', ')}. Say which one`,
    );
  return tableBy(book, only, check);
}

/** Every row of one table, for code that writes them down (L24, rule 41). Nothing is cut and nothing is guessed. */
export async function wholeTable(book: Book, o: WholeArgs): Promise<WholeTable> {
  const t = await theTable(book, o);
  const isAll = o.names !== undefined;
  const out = new Set(
    isAll ? [] : [...t.totalRows, ...t.unsure.flatMap((u) => (u.isOut || u.kind === 'total' ? u.rows : []))],
  );
  const rows = isAll
    ? [...new Set([...t.rows, ...t.totalRows])].sort((a, b) => a - b)
    : t.rows.filter((at) => !out.has(at));
  if (rows.length > o.most)
    throw wrong(`the table has ${rows.length} rows, and at most ${o.most} are taken at once`);
  const columns = t.names.map((name, i) => ({ ...t.column(i), said: unitIn(name) ?? '' }));
  return {
    ...{ id: t.id, columns: [...t.names], leftOut: out.size },
    rows: rows.map((at) => ({
      line: t.grid.rowNumber(at),
      cells: columns.map((c): WholeCell => {
        const v = c.value(t.grid.findIn(at, c.column));
        // What its own cell or the header says. That the cells around it count euros is a guess.
        const unit = v.kind !== 'number' ? '' : v.percent === true ? '%' : (v.unit ?? c.said);
        const cell = t.grid.cell(t.grid.rowNumber(at), c.column);
        return {
          ...{ value: plain(v), shown: cell.shown, status: v.kind === 'bad' ? 'error' : cell.status },
          ...(unit === '' ? {} : { unit }),
        };
      }),
    })),
    ...(isAll ? { around: aroundOf(t) } : {}),
    notes: [
      ...t.doubts,
      ...(out.size === 0
        ? []
        : [
            `${plural(out.size, 'row')} left out as totals or remarks: ${rowsText(
              t,
              [...out].sort((a, b) => a - b),
            )}.`,
          ]),
    ],
  };
}
