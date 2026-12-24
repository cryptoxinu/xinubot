import { place, placeIn, tokensOf } from './answer.ts';
import type { Grid } from './grid.ts';
import { MAP_TOKENS } from './limits.ts';
import { cellsOf, placeText, rangeText } from './refs.ts';
import { isOpen } from './query/conditions.ts';
import { type Found, type Table, infoOf, rowsText, tablesOf } from './tables.ts';
import { Telling, listed, plural } from './telling.ts';
import type { ColumnInfo, FileFacts, Kept, SheetInfo, TableInfo, WorkbookMap } from './types.ts';
import { SumCheck } from './xlsx/check.ts';
import type { Book } from './xlsx/workbook.ts';

/** One sheet with its tables, for the map and for the entries of the search. */
export interface Described {
  info: SheetInfo;
  tables: Table[];
}
export interface Whole {
  sheets: Described[];
  keeps: Kept[];
  telling: Telling;
}

function columnsHidden(grid: Grid): number {
  const { used } = grid;
  return used === null
    ? 0
    : grid.hiddenColumns.reduce(
        (n, h) => n + Math.max(0, Math.min(h.right, used.right) - Math.max(h.left, used.left) + 1),
        0,
      );
}
function notOk(grid: Grid): number {
  let n = 0;
  if (grid.used !== null)
    grid.each(grid.used, (cell) => {
      const status = grid.status(cell);
      if (status !== 'ok' && status !== 'cached') n++;
    });
  return n;
}

/** What a reader has to know before a question about this sheet. */
function tell(grid: Grid, { tables, loose }: Found, notOkCells: number, telling: Telling): void {
  if (loose.length > 0)
    telling.doubt(
      `${plural(loose.length, 'block')} of numbers without a row of names: ${listed(loose.map((r) => placeText(grid.name, rangeText(r))))}. They are in no table; give a range to read them.`,
    );
  for (const t of tables) {
    for (const d of t.doubts) telling.doubt(`${t.id}: ${d}`);
    for (const n of t.notes) telling.note(`${t.id}: ${n}`);
    if (t.maybeRows.length > 0)
      telling.doubt(
        `${t.id}: ${plural(t.maybeRows.length, 'row')} may be a total and no data: ${rowsText(t, t.maybeRows)}. A sum has to say totals: "leave_out" or "keep".`,
      );
    if (t.totalRows.length > 0)
      telling.note(
        `${t.id}: ${plural(t.totalRows.length, 'row')} ${t.totalRows.length === 1 ? 'is a total' : 'are totals'}, left out unless a question says totals: "keep".`,
      );
    const open = t.names.flatMap((name, i) => (isOpen(t.column(i).info) ? [`"${name}"`] : []));
    if (open.length > 0)
      telling.doubt(
        `${t.id}: ${plural(open.length, 'column')} can be read two ways: ${listed(open)}. Say how with read in a query.`,
      );
    const mixed = t.names.flatMap((name, i) => {
      const { others, info } = t.column(i);
      return others > 0 && info.type !== 'text' ? [{ others, name: `"${name}" (${others})` }] : [];
    });
    if (mixed.length > 0)
      telling.doubt(
        `${t.id}: ${plural(
          mixed.reduce((n, m) => n + m.others, 0),
          'cell is',
          'cells are',
        )} of another kind than the rest of the column: ${listed(mixed.map((m) => m.name))}.`,
      );
    const down = grid.merges.filter(
      (m) =>
        m.bottom > m.top &&
        m.top >= t.range.top + t.headerRows &&
        m.bottom <= t.range.bottom &&
        m.left >= t.range.left &&
        m.left <= t.range.right,
    );
    if (down.length > 0)
      telling.doubt(
        `${t.id}: ${plural(down.length, 'merged range')} over several rows. Only the first row of each has the value.`,
      );
  }
  const { size } = grid.differs;
  if (size > 0)
    telling.doubt(
      `${grid.name}: the stored result of ${plural(size, 'sum')} is not what ${size === 1 ? 'its' : 'their'} cells add up to: ${listed(
        [...grid.differs.keys()].slice(0, 6).map((cell) => grid.refOf(cell)),
        5,
      )}. Shown is what the app stored.`,
    );
  if (notOkCells > size)
    telling.doubt(
      `${grid.name}: ${plural(notOkCells - size, 'cell')} with an error or without a sure value.`,
    );
  if (grid.hidesRows) telling.note(`${grid.name}: the sheet hides every row that it does not list.`);
}

export async function readWhole(book: Book): Promise<Whole> {
  const check = new SumCheck(book);
  const keeps = new Set(book.keeps);
  const telling = new Telling();
  telling.add(book);
  const sheets: Described[] = [];
  for (const entry of book.entries) {
    const sheet = await book.sheet(entry.name);
    if (sheet === null) continue;
    const { grid, facts } = sheet;
    await check.check(grid);
    const found = tablesOf(book, sheet);
    for (const k of facts.keeps) keeps.add(k);
    const bad = notOk(grid);
    tell(grid, found, bad, telling);
    sheets.push({
      tables: found.tables,
      info: {
        ...{ name: entry.name, hidden: entry.hidden, protected: facts.protected },
        ...{ used: grid.used === null ? '' : rangeText(grid.used), tables: found.tables.map(infoOf) },
        ...{
          merges: grid.merges.length,
          hiddenRows: grid.hiddenRows.size,
          hiddenColumns: columnsHidden(grid),
        },
        ...{ formulas: grid.formulas.size, notOk: bad },
      },
    });
  }
  if (!check.isWhole)
    telling.doubt(
      '1 check was not finished: there are more sums than one call works out again. The rest is as the app stored it.',
    );
  return { sheets, keeps: [...keeps].sort(), telling };
}

const MOST_WARNINGS = 400;
/** The warnings, as many as fit beside the map. */
function warningsIn(telling: Telling): string[] {
  let left = MOST_WARNINGS;
  return telling.lines(20, (w) => (left -= tokensOf(w)) >= 0);
}

/**
 * The map in pieces of at most 1,500 tokens. A place is the sheet, the table and the column that come next; a sheet or
 * a table that goes on is named again with the rest of what it holds.
 */
export function mapOf(book: Book, file: FileFacts, whole: Whole, after?: string): WorkbookMap {
  const from = placeIn(after, file.tag, 'm');
  const start = (from ?? '0.0.0').split('.').map(Number) as [number, number, number];
  const map: WorkbookMap = {
    file: { ...file, dates: book.dates, calc: book.calc, signed: book.signed },
    ...{ sheets: [], keeps: whole.keeps, exact: whole.telling.isExact },
    warnings:
      from === null
        ? warningsIn(whole.telling)
        : whole.telling.isExact
          ? []
          : [`${plural(whole.telling.count, 'warning')} stood with the first part.`],
  };
  let left = MAP_TOKENS - tokensOf(map) - 30;
  const fits = (piece: unknown): boolean => (left -= tokensOf(piece) + 1) >= 0;
  const stop = (s: number, t: number, c: number): WorkbookMap => ({
    ...map,
    next: place(file.tag, 'm', `${s}.${t}.${c}`),
  });
  for (let s = start[0]; s < whole.sheets.length; s++) {
    const { info } = whole.sheets[s] as Described;
    const sheet: SheetInfo = { ...info, tables: [] };
    if (!fits(sheet)) return stop(s, s === start[0] ? start[1] : 0, 0);
    map.sheets.push(sheet);
    for (let t = s === start[0] ? start[1] : 0; t < info.tables.length; t++) {
      const whole = info.tables[t] as TableInfo;
      const table: TableInfo = { ...whole, columns: [] };
      const first = s === start[0] && t === start[1] ? start[2] : 0;
      if (!fits([table, whole.columns[first]])) return stop(s, t, first);
      sheet.tables.push(table);
      for (let c = first; c < whole.columns.length; c++) {
        const column = whole.columns[c] as ColumnInfo;
        if (c > first && !fits(column)) return stop(s, t, c);
        table.columns.push(column);
      }
    }
  }
  return map;
}
export const isSmall = (t: Table): boolean => t.rows.length <= 50 && cellsOf(t.range) <= 1000;
