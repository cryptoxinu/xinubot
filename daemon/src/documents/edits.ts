import { XinuError } from '../errors.ts';
import { wrong } from './limits.ts';
import type { Condition } from './query/conditions.ts';
import type { CellValue, TableRef } from './types.ts';

/** Sets cells of one sheet to literal values. */
export interface SetCells {
  op: 'set';
  sheet: string;
  cells: { ref: string; value: CellValue }[];
}
/**
 * Adds rows behind the last one of a table, each by the names of its columns, or behind row `after` of the sheet, between
 * two rows of data. It stands alone in its edit.
 */
export interface AppendRows {
  op: 'append';
  table: TableRef;
  rows: Record<string, CellValue>[];
  after?: number;
}
/**
 * Takes the rows out of a table that meet all conditions of `remove`, and puts those that stay in the order of `sort`. It
 * stands alone in its edit.
 */
export interface ArrangeRows {
  op: 'arrange';
  table: TableRef;
  remove?: Condition[];
  sort?: { field: string; dir: 'asc' | 'desc' }[];
}
/** What can be done to a file on the disk. */
/** What can be done to a file on the disk, and to a sheet at a service. */
export type LocalChange = SetCells | AppendRows | ArrangeRows;
/** What a service online does beside them: empty rows between others, and rows that go by their numbers ("12:14"). */
export interface Structure {
  op: 'structure';
  kind: 'insert_rows' | 'delete_rows';
  sheet: string;
  at: string;
}
export type CellChange = LocalChange | Structure;

/** Rows that one edit puts in or takes out. */
export const MOST_ROWS = 1_000;
export function rowsIn(at: string): { from: number; count: number } {
  const m = /^\s*(\d{1,7})(?:\s*[:-]\s*(\d{1,7}))?\s*$/.exec(at);
  const [from, to] = [Number(m?.[1] ?? 0), Number(m?.[2] ?? m?.[1] ?? 0)];
  if (from < 1 || to < from) throw wrong('give the rows in `at` as "12" or "12:14"');
  if (to - from + 1 > MOST_ROWS) throw wrong(`one edit speaks of at most ${MOST_ROWS} rows`);
  return { from, count: to - from + 1 };
}

/** The rows that an edit adds. Null for one that sets cells. */
export const rowsOf = (changes: readonly LocalChange[]): AppendRows | null =>
  changes.find((c) => c.op === 'append') ?? null;
/** The rows that an edit takes out or puts in order. Null for any other one. */
export const arrangedOf = (changes: readonly LocalChange[]): ArrangeRows | null =>
  changes.find((c) => c.op === 'arrange') ?? null;
export const setsOf = (changes: readonly LocalChange[]): SetCells[] => changes.filter((c) => c.op === 'set');

/** Every value that a change brings. Rows that go or move bring none. */
export const valuesOf = (c: LocalChange): CellValue[] =>
  c.op === 'set'
    ? c.cells.map((x) => x.value)
    : c.op === 'append'
      ? c.rows.flatMap((r) => Object.values(r))
      : [];

/** Whether a value is a text that a spreadsheet would take for a formula. */
export const beginsAsFormula = (v: unknown): boolean => typeof v === 'string' && v.startsWith('=');
/**
 * A value as a bot gives it. A text that begins like a formula has ' before it, as somebody types it in a spreadsheet; one
 * without it is a formula, and never becomes a text in silence. `says`: what to do for a formula.
 */
export function typedValue<T>(v: T, says: string): T | string {
  if (beginsAsFormula(v))
    throw new XinuError(
      'invalid_argument',
      `"${String(v).slice(0, 80)}" is a formula. ${says}. For a text that begins so, put ' before it`,
    );
  return typeof v === 'string' && v.startsWith("'=") ? v.slice(1) : v;
}
const NO_FORMULA =
  'None can be written into a sheet that is there yet: a formula of the rows above goes on by itself, and a new file can hold others (`create`)';
/** The changes as they go into the file. */
export const typedChanges = (changes: readonly CellChange[]): CellChange[] =>
  changes.map((c): CellChange => {
    if (c.op === 'set')
      return { ...c, cells: c.cells.map((x) => ({ ...x, value: typedValue(x.value, NO_FORMULA) })) };
    if (c.op !== 'append') return c;
    const rows = c.rows.map((r) =>
      Object.fromEntries(Object.entries(r).map(([name, v]) => [name, typedValue(v, NO_FORMULA)])),
    );
    return { ...c, rows };
  });

/** Cells that one edit may name (L45, "Interfaces"). */
export const MOST_CELLS = 2_000;

export interface OneCell {
  sheet: string;
  ref: string;
  value: CellValue;
}
/** An empty text is an empty cell. */
export const cellsIn = (changes: readonly SetCells[]): OneCell[] =>
  changes.flatMap(({ sheet, cells }) =>
    cells.map(({ ref, value }) => ({ sheet, ref, value: value === '' ? null : value })),
  );

/** One line of what the owner reads of an edit (rule 27). */
export interface DiffLine {
  sheet: string;
  ref: string;
  before: string;
  after: string;
  /** The names of its column and of its row, where a table has them. */
  column?: string;
  row?: string;
  /** Its value hangs on a changed cell and was taken away. The app works it out when it opens the file. */
  derived?: 'value_removed';
}

/** What changes in a Word file or a deck: texts that stand there once, or marks of the form `{{name}}` (rule 25). */
export type TextChange =
  { edits: { find: string; replace: string; in?: string }[] } | { fill: Record<string, string> };
/** Whether a value may bring a name to a cell, or lets one stand where another text has stood. */
export const mayName = (value: CellValue): boolean => value === null || typeof value === 'string';
