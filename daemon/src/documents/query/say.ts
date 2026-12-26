import type { Table } from '../tables.ts';
import { type Telling, plural } from '../telling.ts';
import type { Column } from '../columns.ts';
import { hintOf, isOpen } from './conditions.ts';

/** A column that an answer uses. `isMeasured`: its cells are put together, each for its own row. */
export interface Used {
  column: Column;
  table: Table;
  isMeasured?: boolean;
}
/** Days of which nobody knows the century: only that they were read as days to come. */
export const guessedText = ({ info }: Column, { count, years }: { count: number; years: string }): string =>
  `${plural(count, 'day')} of "${info.name}" ${count === 1 ? 'has a year' : 'have years'} of two digits and ${count === 1 ? 'was' : 'were'} read as ${years}, which is still to come. Meant can be a hundred years before.`;

/**
 * What a reader of the figures has to know of the columns that were used. `kept`: the rows of the first table that
 * stand in the answer.
 */
export function sayColumns(
  used: readonly Used[],
  telling: Telling,
  kept?: { table: Table; rows: ReadonlySet<number> },
): void {
  const doubts: string[] = [];
  for (const { column, table: t, isMeasured } of used) {
    const { name } = column.info;
    if (column.fromText > 0)
      telling.note(
        `${plural(column.fromText, 'cell')} of "${name}" ${column.fromText === 1 ? 'holds' : 'hold'} text. They were read as numbers, because the texts of the column can be read that way. The app itself does not add them.`,
      );
    if (isOpen(column.info))
      doubts.push(
        `1 column can be read two ways and is told as text: "${name}". ${hintOf(column.info) ?? ''}.`,
      );
    if (column.guessed !== null) doubts.push(guessedText(column, column.guessed));
    const merged = mergedCells(t, column.column, isMeasured === true, kept?.table === t ? kept.rows : null);
    if (merged > 0)
      doubts.push(
        `${plural(merged, 'merged cell')} ${merged === 1 ? 'lies' : 'lie'} over "${name}" and more cells beside or below. Only the first cell of each has the value; the others count as empty.`,
      );
  }
  telling.settle('read', doubts);
}
/**
 * Merged ranges in the rows of an answer that hold a value for more cells than the one that has it. `isWhole`: also those
 * that reach over rows alone; of a name they are filled.
 */
function mergedCells(t: Table, column: number, isWhole: boolean, rows: ReadonlySet<number> | null): number {
  const body = t.range.top + t.headerRows;
  const left = new Set([...t.asides.values()].flat());
  return t.grid.merges.filter((m) => {
    if (column < m.left || column > m.right || m.bottom < body) return false;
    if (m.left === m.right && !isWhole) return false;
    for (let row = Math.max(m.top, body); row <= m.bottom; row++) {
      const at = t.grid.placeOf(row);
      if (at >= t.grid.rows || t.grid.rowNumber(at) !== row || left.has(at)) continue;
      if (rows === null ? row <= t.range.bottom : rows.has(at)) return true;
    }
    return false;
  }).length;
}
