import type { Column } from '../columns.ts';
import type { Table } from '../tables.ts';
import { type Telling, plural } from '../telling.ts';
import { hintOf, isOpen } from './conditions.ts';

interface Used {
  column: Column;
  table: Table;
}
/** What a reader of the figures has to know of the columns that were used. */
export function sayColumns(used: readonly Used[], telling: Telling): void {
  for (const { column, table: t } of used) {
    const { name } = column.info;
    if (column.fromText > 0)
      telling.note(
        `${plural(column.fromText, 'cell')} of "${name}" ${column.fromText === 1 ? 'holds' : 'hold'} text. They were read as numbers, because the texts of the column can be read that way. The app itself does not add them.`,
      );
    if (isOpen(column.info))
      telling.doubt(
        `1 column can be read two ways and is told as text: "${name}". ${hintOf(column.info) ?? ''}.`,
      );
    const empty = coveredCells(t, column.column);
    if (empty > 0)
      telling.doubt(
        `"${name}" has merged cells over several rows. Only the first row of each has the value; ${plural(empty, 'cell')} below count${empty === 1 ? 's' : ''} as empty.`,
      );
  }
}
/** Cells of the data that a merged range from above covers, so that they hold nothing of their own. */
function coveredCells(t: Table, column: number): number {
  const body = t.range.top + t.headerRows;
  return t.grid.merges.reduce((n, m) => {
    if (m.bottom === m.top || column < m.left || column > m.right) return n;
    return n + Math.max(0, Math.min(m.bottom, t.range.bottom) - Math.max(m.top + 1, body) + 1);
  }, 0);
}
