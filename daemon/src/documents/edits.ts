import type { CellValue } from './types.ts';

/** Sets cells of one sheet to literal values. The two other kinds of a change are for a file online alone. */
export interface SetCells {
  op: 'set';
  sheet: string;
  cells: { ref: string; value: CellValue }[];
}
export type CellChange =
  | SetCells
  | { op: 'append'; table: string; rows: Record<string, CellValue>[] }
  | {
      op: 'structure';
      kind: 'insert_rows' | 'delete_rows' | 'sort';
      sheet: string;
      at?: string;
      by?: string;
    };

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
