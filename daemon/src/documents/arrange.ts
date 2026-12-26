import { short } from './answer.ts';
import { DOES_NOT_KNOW, goesOnBelow } from './append.ts';
import type { ArrangeRows, DiffLine } from './edits.ts';
import { LIMITS, needsApp, wrong } from './limits.ts';
import { doubtsOf } from './query/conditions.ts';
import { Fields, type Row, comparedOf } from './query/fields.ts';
import { Reader } from './query/readings.ts';
import { comparedUnits } from './query/run.ts';
import { guessedText } from './query/say.ts';
import { ordered } from './query/shapes.ts';
import { Skipped } from './query/skipped.ts';
import { letterOf, rangeText, refOf } from './refs.ts';
import { type Table, tableBy } from './tables.ts';
import { listed, plural } from './telling.ts';
import { SumCheck } from './xlsx/check.ts';
import type { Book } from './xlsx/workbook.ts';

/**
 * Which rows of a table go and in which order the others stand afterwards. It is worked out from what the reader sees of
 * the old file, once by the writer and once by whoever checks its work.
 */
export interface ArrangePlan {
  sheet: string;
  table: Table;
  /** The first and the last row of data. Every row between them is one, too. */
  first: number;
  last: number;
  /** The rows that stay, by their old numbers, in their new order. They stand from `first` on. */
  order: number[];
  /** The rows that go, by their old numbers. */
  gone: number[];
  notes: string[];
}

/** The rows that go and the order of those that stay, once it is sure of each cell that decides it. */
export async function planArranged(book: Book, change: ArrangeRows): Promise<ArrangePlan> {
  const { table: ref, remove = [], sort = [] } = change;
  if (remove.length + sort.length === 0) throw wrong('give `remove`, `sort` or both');
  const table = await tableBy(book, ref, new SumCheck(book));
  const place = dataOf(book, table, typeof ref !== 'string');
  const { grid } = table;
  const fields = new Fields(table);
  checkNames(fields, sort.length > 0);
  const all = place.rows.map((at): Row => ({ at, other: null }));
  const doubts: string[] = [];

  let gone = new Set<number>();
  if (remove.length > 0) {
    const { kept, skipped } = new Reader({ table: ref, where: remove }, fields, null).read(place.rows);
    checkSure(skipped, 'whether its row goes');
    doubts.push(...remove.flatMap((c) => doubtsOf(c.op, c.value, comparedOf(fields.get(c.field)))));
    doubts.push(...comparedUnits({ where: remove }, fields));
    gone = new Set(kept.map((r) => r.at));
    if (gone.size === 0) throw wrong([`no row of ${table.id} meets these conditions`, ...doubts].join('. '));
    if (gone.size === all.length)
      throw wrong(`every row of ${table.id} meets these conditions, and none would stay`);
  }
  const staying = all.filter((r) => !gone.has(r.at));
  const skipped = new Skipped();
  const kept = ordered(sort, fields, staying, { skipped, doubts });
  checkSure(skipped, 'where its row goes');
  const numbers = (rows: readonly Row[]): number[] => rows.map((r) => grid.rowNumber(r.at));
  const plan = {
    ...{ sheet: grid.name, table, first: place.first, last: place.last, order: numbers(kept) },
    gone: numbers(all.filter((r) => gone.has(r.at))),
  };
  if (plan.gone.length === 0 && movedIn(plan).length === 0)
    throw wrong(`the rows of ${table.id} stand in this order already`);
  for (const name of new Set([...remove, ...sort].map((x) => x.field))) {
    const f = fields.get(name);
    if (f.column.guessed !== null) doubts.push(guessedText(f.column, f.column.guessed));
    const blanks = fields.blanks(f, 'name');
    if (blanks !== null)
      doubts.push(
        `${plural(blanks.cells.size, 'empty cell')} of "${f.label}" counted as empty and not as the name above`,
      );
  }
  for (const { field } of sort) {
    const { column, label, part } = fields.get(field);
    if (part === null && column.units.length > 1)
      doubts.push(`the order of "${label}" compares ${column.units.length} units as if they were one`);
  }
  const share =
    plan.gone.length === 0
      ? []
      : [
          `${plan.gone.length} of ${plural(all.length, 'row')} ${plan.gone.length === 1 ? 'goes' : 'go'}, and ${plan.order.length} ${plan.order.length === 1 ? 'stays' : 'stay'}`,
        ];
  if (plan.gone.length > MOST_GONE)
    share.push(`only the first ${MOST_GONE} rows that go are named one by one`);
  return { ...plan, notes: [...share, ...new Set(doubts)] };
}

/** The rows of data, when they stand one below the other and nothing beside them belongs to something else. */
function dataOf(
  book: Book,
  table: Table,
  isStated: boolean,
): { rows: number[]; first: number; last: number } {
  const { grid, range, id } = table;
  const inside = table.rows.filter((at) => grid.rowNumber(at) <= range.bottom).sort((a, b) => a - b);
  const [top, end] = [inside[0], inside.at(-1)];
  if (top === undefined || end === undefined) throw wrong(`${id} has no row of data`);
  const [first, last] = [grid.rowNumber(top), grid.rowNumber(end)];
  if (goesOnBelow(table))
    throw wrong(`${id} seems to go on below a blank row, so nobody can say where it ends. ${DOES_NOT_KNOW}`);
  if (!isStated) {
    const [doubt] = table.doubts;
    if (doubt !== undefined) throw wrong(`${doubt} ${DOES_NOT_KNOW}`);
    const unsure = new Set([...table.maybeRows, ...table.unsure.flatMap((u) => u.rows)]);
    const open = inside.find((at) => unsure.has(at));
    if (open !== undefined)
      throw wrong(`row ${grid.rowNumber(open)} of ${id} may be a total or a remark. ${DOES_NOT_KNOW}`);
  }
  const data = new Set(inside);
  for (let row = first; row <= last; row++) {
    const at = grid.placeOf(row);
    if (grid.rowNumber(at) === row && data.has(at)) continue;
    throw needsApp(
      `row ${row} stands between the rows of ${id} and is none of them: it is empty, a heading or a total`,
    );
  }
  const hidden = inside.filter((at) => grid.isHidden(grid.rowNumber(at)));
  if (hidden.length > 0)
    throw needsApp(
      `${plural(hidden.length, 'row')} of ${id} ${hidden.length === 1 ? 'is' : 'are'} hidden, maybe by a filter, and nobody would see what became of ${hidden.length === 1 ? 'it' : 'them'}`,
    );
  const uneven =
    book.fields === undefined ? undefined : inside.find((at) => grid.uneven.has(grid.rowNumber(at)));
  if (uneven !== undefined)
    throw needsApp(
      `line ${grid.rowNumber(uneven)} has more or fewer fields than the others, so its values may stand in the wrong column`,
    );
  grid.each({ top: first, bottom: last, left: 1, right: LIMITS.columns }, (_, row, column) => {
    if (column < range.left || column > range.right)
      throw needsApp(`${refOf(row, column)} stands beside the table and would have to go with its row`);
  });
  return { rows: inside, first, last };
}

/** A name that is written once for several rows would come to stand over others. */
function checkNames(fields: Fields, isSorted: boolean): void {
  for (const name of fields.table.names) {
    const blanks = fields.blanks(fields.get(name), 'name');
    if (blanks?.isLikely !== true) continue;
    throw needsApp(
      `"${name}" is written once for several rows and left empty below, so a row that ${isSorted ? 'moves' : 'goes'} would lose its name or take that of others`,
    );
  }
}
function checkSure(skipped: Skipped, what: string): void {
  if (skipped.count === 0) return;
  const cells = skipped.part(0).slice(0, 5);
  throw wrong(
    `${plural(skipped.count, 'cell')} cannot say ${what}: ${listed(cells.map((c) => `${c.ref} (${c.why})`))}`,
  );
}

/** The rows that stand in another order than before, by their old and their new number. */
export function movedIn({
  first,
  order,
}: Pick<ArrangePlan, 'first' | 'order'>): { from: number; to: number }[] {
  const before = [...order].sort((a, b) => a - b);
  return order.flatMap((from, i) => (from === before[i] ? [] : [{ from, to: first + i }]));
}

/** An area is only as good as all of its rows: null for one that holds some of those that move or go, and not all. */
export function areaAfter(
  { first, last, gone }: Pick<ArrangePlan, 'first' | 'last' | 'gone'>,
  { top, bottom }: { top: number; bottom: number },
): [top: number, bottom: number] | null {
  const up = (row: number): number => (row >= LIMITS.rows ? row : row - gone.length);
  if (bottom < first) return [top, bottom];
  if (top > last) return [up(top), up(bottom)];
  return top <= first && bottom >= last ? [top, up(bottom)] : null;
}

/** Pieces of a text in another order. What stood between them stays between those that stand there now. */
export function reordered(
  text: string,
  pieces: ReadonlyMap<number, { from: number; to: number }>,
  { first, last, order }: ArrangePlan,
  write: (old: string, row: number, to: number) => string = (old) => old,
): { from: number; to: number; text: string } {
  const at = (row: number): { from: number; to: number } => {
    const piece = pieces.get(row);
    if (piece === undefined) throw needsApp(`the file holds no row ${row}`);
    return piece;
  };
  const out = order.map((row, i) => {
    const { from, to } = at(row);
    const between = i === 0 ? '' : text.slice(at(first + i - 1).to, at(first + i).from);
    return between + write(text.slice(from, to), row, first + i);
  });
  return { from: at(first).from, to: at(last).to, text: out.join('') };
}

/** So many rows that go are named with their values. An answer of the parser holds no more. */
export const MOST_GONE = 5_000;
/** What the owner reads of it: the rows that go, and then those that stand elsewhere (rule 27). */
export function* linesOf(plan: ArrangePlan): Generator<DiffLine> {
  const { sheet, table, gone } = plan;
  const { grid, range } = table;
  const line = (row: number, after: string): DiffLine => {
    const cells = table.names.map((_, i) => grid.shown(grid.find(row, range.left + i)));
    const ref = rangeText({ ...range, top: row, bottom: row });
    return { sheet, ref, before: short(cells.join(' | '), 200), after };
  };
  for (const row of gone) yield line(row, 'taken out');
  for (const { from, to } of movedIn(plan)) yield line(from, `goes to row ${to}`);
}

/** Typed totals outside the rows that count those that go (rule 18). */
export function staleAfter({ table, first, last, gone }: ArrangePlan): string[] {
  const { grid, range } = table;
  if (gone.length === 0) return [];
  // A text file holds only texts, and its columns say which of them are numbers.
  const isNumber = (cell: number, column: number): boolean =>
    cell >= 0 && table.column(column - range.left).value(cell).kind === 'number';
  const columns = table.names.flatMap((_, i) =>
    gone.some((row) => isNumber(grid.find(row, range.left + i), range.left + i)) ? [range.left + i] : [],
  );
  return [...table.totalRows, ...table.maybeRows].flatMap((place) => {
    const row = grid.rowNumber(place);
    if (row >= first && row <= last) return [];
    return columns.flatMap((column) => {
      const cell = grid.findIn(place, column);
      if (!isNumber(cell, column) || grid.formulas.has(cell)) return [];
      const ref = `${letterOf(column)}${row > last ? row - gone.length : row}`;
      return [
        `${grid.name}!${ref} (${short(grid.shown(cell), 40)}) is a typed total and still counts the rows that go`,
      ];
    });
  });
}
