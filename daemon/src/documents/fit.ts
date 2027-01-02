import type { Column } from './columns.ts';
import { dateText } from './dates.ts';
import type { OneCell } from './edits.ts';
import type { Grid } from './grid.ts';
import { DocFault, wrong } from './limits.ts';
import { numberText } from './numbers.ts';
import { isIn, parseRef } from './refs.ts';
import { type Table, tablesOf } from './tables.ts';
import type { Book } from './xlsx/workbook.ts';

/** Where a named cell lies: its place, and the column of the table that holds it. */
export interface Placed {
  cell: OneCell;
  grid: Grid;
  row: number;
  column: number;
  table?: Table;
  /** What the column holds. Missing for a cell above or outside the rows of a table. */
  holds?: Column;
}

/** Finds each cell and the column it belongs to. `ref` and `sheet` come back as the file writes them. */
export async function place(book: Book, cells: readonly OneCell[]): Promise<Placed[]> {
  const tables = new Map<string, Table[]>();
  const seen = new Set<string>();
  const out: Placed[] = [];
  for (const c of cells) {
    const sheet = await book.sheet(c.sheet);
    if (sheet === null)
      throw new DocFault(
        'not_found',
        `there is no sheet "${c.sheet}". There is: ${book.entries.map((e) => `"${e.name}"`).join(', ')}`,
      );
    const { grid } = sheet;
    const at = parseRef(c.ref);
    if (at === null) throw wrong(`"${c.ref}" is no cell. Give one as B4`);
    const ref = c.ref.replaceAll('$', '').toUpperCase();
    if (seen.has(`${grid.name}!${ref}`)) throw wrong(`${grid.name}!${ref} is named twice`);
    seen.add(`${grid.name}!${ref}`);
    let known = tables.get(grid.name);
    if (known === undefined) tables.set(grid.name, (known = tablesOf(book, sheet).tables));
    const table = known.find((t) => isIn(t.range, at.row, at.column));
    const isData = table !== undefined && at.row >= table.range.top + table.headerRows;
    out.push({
      ...{ cell: { ...c, sheet: grid.name, ref }, grid, row: at.row, column: at.column },
      ...(table === undefined ? {} : { table }),
      ...(isData ? { holds: table.column(at.column - table.range.left) } : {}),
    });
  }
  return out;
}

const HOLDS: Record<string, string> = {
  ...{ number: 'numbers', percent: 'shares, such as 0.05 for 5%', bool: 'true or false' },
  ...{ date: 'days', datetime: 'days with a time', text: 'texts' },
};

/** A new value is of the kind that its column holds, and a text is none that only looks like a number (rule 23). */
export function checkFit({ cell, holds }: Placed): void {
  const { value } = cell;
  const at = `${cell.sheet}!${cell.ref}`;
  if (value === null) return;
  const type = holds?.info.type ?? 'empty';
  const kind =
    typeof value === 'string'
      ? 'text'
      : typeof value === 'boolean'
        ? 'bool'
        : 'n' in value
          ? 'number'
          : 'date';
  const isOpen = type === 'empty' || type === 'mixed';
  if (kind === 'text' && type !== 'text' && typeof value === 'string') {
    if (numberText(value) !== null)
      throw wrong(`${at}: "${value}" looks like a number. Give {n: "12.5"} for a number`);
    if (dateText(value) !== null)
      throw wrong(`${at}: "${value}" looks like a day. Give {date: "2026-03-31"} for a day`);
  }
  if (isOpen) return;
  const fits =
    kind === 'number'
      ? type === 'number' || type === 'percent'
      : kind === 'date'
        ? type === 'date' || type === 'datetime'
        : kind === type;
  if (!fits)
    throw wrong(
      `${at}: the column "${holds?.info.name}" holds ${HOLDS[type]}, and the new value is none${
        holds?.info.note?.startsWith('ambiguous') === true || holds?.info.note === 'leading_zeros'
          ? '. Its values can be read two ways or are marks, so give the new one as a text, just as it is to stand there'
          : ''
      }`,
    );
}
