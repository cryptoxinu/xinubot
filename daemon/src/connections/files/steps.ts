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
  | SortStep;
export interface SortStep {
  step: 'sort';
  sheetId: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  column: number;
  isDown: boolean;
}
