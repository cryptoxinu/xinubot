import { numberText } from '../numbers.ts';
import type { Table } from '../tables.ts';

/** Empty cells of a column that say what a cell above them says: below a merged cell, or below a name written once. */
export interface Blanks {
  /** The cell that speaks for each, by the row. */
  cells: ReadonlyMap<number, number>;
  /** It is more likely so than that they say nothing. */
  isLikely: boolean;
  isMerged: boolean;
}

/** The first and the last cell of a merged range in one column, by the number of the row. */
function mergedOver(t: Table, column: number): Map<number, number> {
  const over = new Map<number, number>();
  const top = t.range.top + t.headerRows;
  for (const m of t.grid.merges) {
    if (m.bottom === m.top || column < m.left || column > m.right || m.bottom < top) continue;
    const cell = t.grid.find(m.top, m.left);
    if (cell < 0) continue;
    for (let row = Math.max(m.top + 1, top); row <= m.bottom; row++) over.set(row, cell);
  }
  return over;
}

/** Null when no cell of the column can say what one above it says. */
export function blanksOf(t: Table, index: number): Blanks | null {
  const { grid } = t;
  const column = t.range.left + index;
  const isBlank = (cell: number): boolean =>
    cell < 0 || grid.isError(cell) || grid.textOf(cell)?.trim() === '';
  if (![...t.rows, ...t.totalRows].some((at) => isBlank(grid.findIn(at, column)))) return null;
  const merged = mergedOver(t, column);
  const cells = new Map<number, number>();
  // A total says a name too, as the region over its products in an outline.
  const rows = t.totalRows.length === 0 ? t.rows : [...t.rows, ...t.totalRows].sort((a, b) => a - b);
  let [name, last, isTwice, isFirst, blanks, isWord] = [-1, '', false, true, 0, true];
  let isAfterBlank = false;
  const seen = new Set<string>();
  let isAgain = false;
  for (const at of rows) {
    const cell = grid.findIn(at, column);
    if (isBlank(cell)) {
      const over = merged.get(grid.rowNumber(at)) ?? name;
      if (over >= 0) cells.set(at, over);
      else if (isFirst) isTwice = true;
      blanks++;
      isAfterBlank = true;
      isFirst = false;
      continue;
    }
    const text = grid.shown(cell).trim();
    // An amount names no rows, and a text can hold one: `1,250.00 EUR`.
    if (grid.textOf(cell) === null || numberText(text) !== null) isWord = false;
    if (!isAfterBlank && text === last) isTwice = true;
    if (seen.has(text)) isAgain = true;
    seen.add(text);
    [name, last, isFirst, isAfterBlank] = [cell, text, false, false];
  }
  if (blanks === 0) return null;
  if (merged.size > 0) {
    const own = new Map([...cells].filter(([at]) => merged.has(grid.rowNumber(at))));
    if (own.size > 0) return { cells: own, isLikely: true, isMerged: true };
  }
  // A name that stands in two rows one below the other is written each time, so a blank says nothing.
  if (!isWord || isTwice || cells.size === 0 || seen.size < 2) return null;
  const isOften = blanks * 4 >= rows.length;
  const isFront = Array.from({ length: index }, (_, i) => i).every((i) => blanksOf(t, i)?.isLikely ?? false);
  if (isFront && isOften) return { cells, isLikely: true, isMerged: false };
  return isAgain ? null : { cells, isLikely: false, isMerged: false };
}
