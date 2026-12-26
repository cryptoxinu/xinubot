/**
 * What a cell holds, as one text by which two moments are compared: `n:` and digits, `s:` and a text, `b:`, `f:` and a
 * formula, `w:` for what the formula of another cell has put there, and nothing for an empty one.
 */
export type Holds = string;

/** How a service shows a day: its kind there, and the pattern. */
export interface Look {
  type: 'DATE' | 'DATE_TIME';
  pattern: string;
}
/**
 * One step at a service, in no words of it. Rows and columns count from 1. The steps of an edit go out in one batch and
 * in this order, so each speaks of the places that those before it have left.
 */
export type Step =
  | { step: 'put'; sheetId: number; row: number; column: number; holds: Holds; look?: Look }
  | { step: 'insert'; sheetId: number; row: number; count: number; isLikeAbove: boolean }
  | { step: 'delete'; sheetId: number; row: number; count: number }
  | SortStep
  | AddStep;
export interface SortStep {
  step: 'sort';
  sheetId: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** The first column counts most. */
  by: { column: number; isDown: boolean }[];
}
/** Rows at the end of a table that the workbook names, which grows by them. */
export interface AddStep {
  step: 'add';
  sheetId: number;
  table: string;
  /** Where the first of them comes to stand, from the first column of the table on. */
  row: number;
  left: number;
  rows: Holds[][];
}

/** Every value that steps write. */
export const writtenBy = (steps: readonly Step[]): Holds[] =>
  steps.flatMap((s) => (s.step === 'put' ? [s.holds] : s.step === 'add' ? s.rows.flat() : []));

/** Of a formula that a change neither moves nor writes over: only that there is one. */
export const ANY_FORMULA: Holds = 'f:';
/** A row as it has to be when a change goes out: what its cells hold from `left` on. */
export interface RowHolds {
  sheetId: number;
  row: number;
  left: number;
  holds: Holds[];
}
/**
 * What the change was planned on, for a second look right before it goes out: the names of the sheets with their numbers,
 * and the rows. A workbook of Excel has no numbers of sheets, so there each is made of the name.
 */
export interface InBook {
  sheets: { id: number; name: string }[];
  rows: RowHolds[];
}
