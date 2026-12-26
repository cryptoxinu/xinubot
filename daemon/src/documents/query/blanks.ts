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

/**
 * What a question does with a column. As a `name` it says which rows are meant, by equal values. As a `size` it is put
 * together or compared by size.
 */
export type Use = 'name' | 'size';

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

/** What one cell holds. A whole number can be a year, the number of an order or a code, and then it names its row. */
function heldBy(t: Table, index: number, cell: number): 'amount' | 'whole' | 'year' | 'word' {
  const text = t.grid.textOf(cell)?.trim();
  if (text !== undefined) {
    if (/^\d+$/.test(text)) return /^(?:19|20)\d\d$/.test(text) ? 'year' : 'whole';
    // `1,250.00 EUR` is an amount, `4711-B` a word, and `03.2024` a month.
    return numberText(text) === null || /^(?:0[1-9]|1[0-2])\.(?:19|20)\d\d$/.test(text) ? 'word' : 'amount';
  }
  const column = t.column(index);
  const v = column.value(cell);
  if (v.kind === 'date' || v.kind === 'datetime') return 'word';
  if (v.kind !== 'number' || v.percent === true || column.unitOf(v) !== '' || !/^\d+$/.test(v.text))
    return 'amount';
  return /^(?:19|20)\d\d$/.test(v.text) ? 'year' : 'whole';
}

/**
 * Null when no cell of the column can say what one above it says. `known`: what was found for the columns before it.
 */
export function blanksOf(
  t: Table,
  index: number,
  use: Use = 'name',
  known: Map<number, Blanks | null> = new Map<number, Blanks | null>(),
): Blanks | null {
  const { grid } = t;
  const column = t.range.left + index;
  const isBlank = (cell: number): boolean =>
    cell < 0 || grid.isError(cell) || grid.textOf(cell)?.trim() === '';
  if (![...t.rows, ...t.totalRows].some((at) => isBlank(grid.findIn(at, column)))) return null;
  const merged = mergedOver(t, column);
  const cells = new Map<number, number>();
  // A total says a name too, as the region over its products in an outline.
  const rows = t.totalRows.length === 0 ? t.rows : [...t.rows, ...t.totalRows].sort((a, b) => a - b);
  let [name, last, isTwice, isFirst, blanks] = [-1, '', false, true, 0];
  const held = { amount: 0, whole: 0, year: 0, word: 0 };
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
    held[heldBy(t, index, cell)]++;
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
  if (isTwice || cells.size === 0 || seen.size < 2) return null;
  const filled = held.amount + held.whole + held.year + held.word;
  // Years stay names when a question asks for those from one on. Other numbers are amounts there.
  if (use === 'size' && (held.amount + held.whole) * 2 >= filled) return null;
  const isOften = blanks * 4 >= rows.length;
  let isFront = true;
  for (let i = 0; i < index && isFront; i++) {
    if (!known.has(i)) known.set(i, blanksOf(t, i, 'name', known));
    isFront = known.get(i)?.isLikely ?? false;
  }
  // An amount names no rows. In front of the others `1.2` is rather the number of a section.
  if (held.amount * 2 >= filled && !(isFront && isOften)) return null;
  if (isFront && isOften) return { cells, isLikely: true, isMerged: false };
  return isAgain ? null : { cells, isLikely: false, isMerged: false };
}
