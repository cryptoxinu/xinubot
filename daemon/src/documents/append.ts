import type { AppendRows, OneCell } from './edits.ts';
import { checkFit } from './fit.ts';
import { short } from './answer.ts';
import { LIMITS, needsApp, wrong } from './limits.ts';
import { type Range, isIn, letterOf, refOf } from './refs.ts';
import { type Table, indexOf, tableBy, unknown } from './tables.ts';
import { SumCheck } from './xlsx/check.ts';
import type { Book } from './xlsx/workbook.ts';

/**
 * Where new rows of a table go. It is worked out from what the reader sees of the old file, once by the writer and once
 * by whoever checks its work.
 */
export interface RowsPlan {
  sheet: string;
  table: Table;
  /** The first and the last row of data, and the columns of the table. */
  first: number;
  last: number;
  left: number;
  right: number;
  /** The last row of the table: that of its totals, where it has some below the data. */
  bottom: number;
  /** So many rows are new. They stand right behind `last`. */
  count: number;
  /** What stands below goes down by so many rows, as there is no room for the new ones. */
  isMoved: boolean;
  /** What was given for the new rows. */
  cells: { row: number; column: number; value: OneCell['value'] }[];
  /** Columns whose formula goes on in the new rows. */
  carried: number[];
}

export const DOES_NOT_KNOW =
  'Give the table as {sheet, range, headerRows}, with a range that ends at the last row of its data';

/** The place of the new rows, once every value fits the column that it goes to (rule 23). */
export async function planRows(book: Book, { table: ref, rows }: AppendRows): Promise<RowsPlan> {
  const table = await tableBy(book, ref, new SumCheck(book));
  const { grid, range } = table;
  const isStated = typeof ref !== 'string';
  const from = range.top + table.headerRows;
  const at = table.rows.filter(
    (i) => isIn(range, grid.rowNumber(i), range.left) && grid.rowNumber(i) >= from,
  );
  const place = at.reduce((a, b) => Math.max(a, b), -1);
  if (place < 0) throw wrong(`${table.id} has no row of data yet, which the new ones could follow. Use set`);
  const last = grid.rowNumber(place);
  if (goesOnBelow(table))
    throw wrong(
      `${table.id} seems to go on below a blank row, so nobody can say where it ends. ${DOES_NOT_KNOW}`,
    );
  const isOpen = table.maybeRows.includes(place) || table.unsure.some((u) => u.rows.includes(place));
  if (isOpen && !isStated)
    throw wrong(`the last row of ${table.id}, row ${last}, may be a total or a remark. ${DOES_NOT_KNOW}`);

  const plan = {
    ...{ sheet: grid.name, table, first: from, last, left: range.left, right: range.right },
    ...{ bottom: range.bottom, count: rows.length },
  };
  if (last + rows.length > LIMITS.rows) throw wrong('the sheet has no room for so many rows');
  const own = book.tables.find((t) => t.sheet === grid.name && isIn(t.range, last, range.left));
  // A line of a text goes in between two others, whatever stands below.
  const isMoved = book.fields !== undefined || (own?.totalsRows ?? 0) > 0 || isFull(plan);
  if (isMoved) checkBeside(plan);
  return { ...plan, isMoved, ...valuesOf(plan, rows) };
}

/** Whether records stand below a blank row. A total there is none, and a table that the file names ends where it says. */
export function goesOnBelow({ kind, grid, range, rows, unsure }: Table): boolean {
  if (kind === 'named') return false;
  const out = new Set(unsure.flatMap((u) => (u.isOut ? u.rows : [])));
  return rows.some((i) => grid.rowNumber(i) > range.bottom && !out.has(i));
}

type Place = Omit<RowsPlan, 'isMoved' | 'cells' | 'carried'>;
/** Whether something stands where the new rows go or right behind them, where it would seem to belong to the table. */
function isFull({ table: { grid }, last, left, right, count }: Place): boolean {
  let isAny = false;
  grid.each({ top: last + 1, bottom: last + count + 1, left, right }, () => {
    isAny = true;
  });
  return isAny;
}
/** A row that goes down takes all of the sheet with it, so nothing beside the table may be torn apart. */
function checkBeside({ table: { grid }, last, left, right }: Place): void {
  const all: Range = { top: last, bottom: last + 1, left: 1, right: LIMITS.columns };
  const above = new Set<number>();
  grid.each(all, (_, row, column) => {
    if (isIn({ ...all, left, right }, row, column)) return;
    if (row === last) above.add(column);
    else if (above.has(column))
      throw needsApp(
        `there is no room under the table, and what stands beside it at ${refOf(last, column)} would be torn apart by new rows`,
      );
  });
}

function valuesOf(p: Place, rows: AppendRows['rows']): Pick<RowsPlan, 'cells' | 'carried'> {
  const { table, last, left, sheet } = p;
  const { grid } = table;
  const isFormula = (i: number): boolean => grid.formulas.has(grid.find(last, left + i));
  const cells: RowsPlan['cells'] = [];
  rows.forEach((given, k) => {
    const seen = new Set<number>();
    for (const [name, raw] of Object.entries(given)) {
      const i = indexOf(table, name);
      if (i < 0) throw unknown(table, name);
      if (seen.has(i)) throw wrong(`the ${k + 1}. new row names the column "${table.names[i]}" twice`);
      seen.add(i);
      const value = raw === '' ? null : raw;
      if (value === null) continue;
      const row = last + 1 + k;
      const cell = { sheet, ref: refOf(row, left + i), value };
      if (isFormula(i))
        throw wrong(
          `the column "${table.names[i]}" is worked out by a formula, which goes on in the new rows by itself. Leave it out`,
        );
      checkFit({ cell, grid, row: last, column: left + i, table, holds: table.column(i) });
      cells.push({ row, column: left + i, value });
    }
    if (!cells.some((c) => c.row === last + 1 + k)) throw wrong(`the ${k + 1}. new row holds nothing`);
    table.names.forEach((name, i) => {
      if (seen.has(i) || isFormula(i) || !table.column(i).info.formula) return;
      throw wrong(
        `the column "${name}" is worked out by formulas, but not in ${refOf(last, left + i)}, the last row, so none goes on. Give a value for it, or null`,
      );
    });
  });
  const carried = table.names.flatMap((_, i) => (isFormula(i) ? [left + i] : []));
  return { cells, carried };
}

/** Typed totals of the table that do not count the new rows (rule 18). */
export function staleTotals({ table, cells, last, count, isMoved }: RowsPlan): string[] {
  const { grid } = table;
  const numbers = new Set(
    cells.flatMap((c) =>
      typeof c.value === 'object' && c.value !== null && 'n' in c.value ? [c.column] : [],
    ),
  );
  return [...table.totalRows, ...table.maybeRows].flatMap((place) => {
    const row = grid.rowNumber(place);
    return [...numbers].flatMap((column) => {
      const cell = grid.findIn(place, column);
      if (row <= last || cell < 0 || grid.formulas.has(cell) || grid.value(cell).kind !== 'number') return [];
      const ref = `${letterOf(column)}${row + (isMoved ? count : 0)}`;
      return [
        `${grid.name}!${ref} (${short(grid.shown(cell), 40)}) is a typed total and does not count the new rows`,
      ];
    });
  });
}

/** A reference to cells of the sheet: `B2:B9` is a range and `B2` is none. `isFixed`: both its rows stand fast (`$`). */
export interface Reach extends Range {
  isRange: boolean;
  isFixed: boolean;
}
/** The row that holds afterwards what this one holds now. */
export const rowAfter = ({ isMoved, last, count }: RowsPlan, row: number): number =>
  isMoved && row > last && row < LIMITS.rows ? row + count : row;
/**
 * The first and the last row of a reference afterwards. It follows the cells that go down. One that ended with the data
 * takes the new rows in: from outside when it read all of the data, from the rows below the data in any case, and from
 * the data itself only when it stands fast, as in `B9/SUM(B$2:B$9)`. A sum that runs along with its row stays.
 * `from`: the cell of the sheet that holds it, or null for any other place.
 */
export function reachAfter(
  p: RowsPlan,
  r: Reach,
  from: { row: number; column: number } | null,
): [top: number, bottom: number] {
  const to = p.last + p.count;
  return [rowAfter(p, r.top), takesIn(p, r, from) ? to : rowAfter(p, r.bottom)];
}
function takesIn(p: RowsPlan, r: Reach, from: { row: number; column: number } | null): boolean {
  if (!r.isRange || r.bottom !== p.last || !isInColumns(p, r)) return false;
  const isInside = from !== null && from.column >= p.left && from.column <= p.right && from.row >= p.first;
  if (isInside && from.row > p.last) return true;
  return r.top <= p.first && (!isInside || r.isFixed);
}
/** Rows that go down are new all along; without that only the columns of the table are ours. */
const isInColumns = ({ isMoved, left, right }: RowsPlan, r: Range): boolean =>
  isMoved ? r.left <= right && r.right >= left : r.left >= left && r.right <= right;
/** The cells of a format or a rule for values afterwards. One that ended with the data goes on in the new rows. */
export function coverAfter(p: RowsPlan, r: Range): [top: number, bottom: number] {
  const goesOn = r.bottom === p.last && (r.top < p.last || p.first === p.last) && isInColumns(p, r);
  return [rowAfter(p, r.top), goesOn ? p.last + p.count : rowAfter(p, r.bottom)];
}
