import { unitIn } from '../columns.ts';
import { plain } from '../grid.ts';
import { wrong } from '../limits.ts';
import { type Table, rowsText, tableBy, tablesOf } from '../tables.ts';
import { plural } from '../telling.ts';
import type { CellValue, Status, TableRef } from '../types.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';

/** A cell for code, not for a model: whole, with what it counts and how sure it is. */
export interface WholeCell {
  value: CellValue;
  shown: string;
  unit?: string;
  status: Status;
}
export interface WholeTable {
  id: string;
  columns: string[];
  /** `line`: the number of the row in its sheet, or of the record in a text. */
  rows: { line: number; cells: WholeCell[] }[];
  /** The totals of the table, which are no data. */
  leftOut: number;
  notes: string[];
}
export interface WholeArgs {
  table?: TableRef;
  /** More rows than this are refused, as a part of them would look like all. */
  most: number;
}

/** The one table that is meant. With several, somebody has to say which. */
async function theTable(book: Book, ref: TableRef | undefined): Promise<Table> {
  const check = new SumCheck(book);
  if (ref !== undefined) return tableBy(book, ref, check);
  const ids: string[] = [];
  for (const { name } of book.entries) {
    const sheet = await book.sheet(name);
    if (sheet !== null) ids.push(...tablesOf(book, sheet).tables.map((t) => t.id));
  }
  const [only] = ids;
  if (only === undefined) throw wrong('there is no table in this file. Give {sheet, range, headerRows}');
  if (ids.length > 1)
    throw wrong(
      `there are ${ids.length} tables: ${ids
        .slice(0, 20)
        .map((id) => `"${id}"`)
        .join(', ')}. Say which one`,
    );
  return tableBy(book, only, check);
}

/** Every row of one table, for code that writes them down (L24, rule 41). Nothing is cut and nothing is guessed. */
export async function wholeTable(book: Book, o: WholeArgs): Promise<WholeTable> {
  const t = await theTable(book, o.table);
  const out = new Set([
    ...t.totalRows,
    ...t.unsure.flatMap((u) => (u.isOut || u.kind === 'total' ? u.rows : [])),
  ]);
  const rows = t.rows.filter((at) => !out.has(at));
  if (rows.length > o.most)
    throw wrong(`the table has ${rows.length} rows, and at most ${o.most} are taken at once`);
  const columns = t.names.map((name, i) => ({ ...t.column(i), said: unitIn(name) ?? '' }));
  return {
    ...{ id: t.id, columns: [...t.names], leftOut: out.size },
    rows: rows.map((at) => ({
      line: t.grid.rowNumber(at),
      cells: columns.map((c): WholeCell => {
        const v = c.value(t.grid.findIn(at, c.column));
        // What its own cell or the header says. That the cells around it count euros is a guess.
        const unit = v.kind !== 'number' ? '' : v.percent === true ? '%' : (v.unit ?? c.said);
        const cell = t.grid.cell(t.grid.rowNumber(at), c.column);
        return {
          ...{ value: plain(v), shown: cell.shown, status: v.kind === 'bad' ? 'error' : cell.status },
          ...(unit === '' ? {} : { unit }),
        };
      }),
    })),
    notes: [
      ...t.doubts,
      ...(out.size === 0
        ? []
        : [
            `${plural(out.size, 'row')} left out as totals or remarks: ${rowsText(
              t,
              [...out].sort((a, b) => a - b),
            )}.`,
          ]),
    ],
  };
}
