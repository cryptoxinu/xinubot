import { place, placeIn, tokensOf } from './answer.ts';
import type { Grid } from './grid.ts';
import { MAP_TOKENS } from './limits.ts';
import { cellsOf, placeText, rangeText } from './refs.ts';
import { isOpen } from './query/conditions.ts';
import { type Found, type Table, infoOf, spanOf, tablesOf, unsureText } from './tables.ts';
import { type Claim, Telling, listed, plural } from './telling.ts';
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

/** What a map has to show. The rest depends on a question. */
const OF_MAPS = ['file', 'rows', 'totals', 'read', 'cells'] as const satisfies readonly Claim[];
type Doubts = Record<(typeof OF_MAPS)[number], string[]>;

/** What a reader has to know before a question about this sheet. */
function tell(
  grid: Grid,
  { tables, loose }: Found,
  notOkCells: number,
  doubts: Doubts,
  telling: Telling,
): void {
  if (loose.length > 0)
    doubts.rows.push(
      `${plural(loose.length, 'block')} of numbers without a row of names: ${listed(loose.map((r) => placeText(grid.name, rangeText(r))))}. They are in no table; give a range to read them.`,
    );
  for (const t of tables) {
    doubts.rows.push(...t.doubts.map((d) => `${t.id}: ${d}`));
    telling.note(...t.notes.map((n) => `${t.id}: ${n}`));
    for (const u of t.unsure)
      (u.kind === 'total' ? doubts.totals : doubts.rows).push(`${t.id}: ${unsureText(t, u)}`);
    if (t.totalRows.length > 0)
      telling.note(
        `${t.id}: ${plural(t.totalRows.length, 'row')} ${t.totalRows.length === 1 ? 'is a total' : 'are totals'}, left out unless a question says totals: "keep".`,
      );
    const open = t.names.flatMap((name, i) => (isOpen(t.column(i).info) ? [`"${name}"`] : []));
    if (open.length > 0)
      doubts.read.push(
        `${t.id}: ${plural(open.length, 'column')} can be read two ways: ${listed(open)}. Say how with read in a query.`,
      );
    const guessed = t.names.flatMap((name, i) => {
      const { guessed } = t.column(i);
      return guessed === null ? [] : [`"${name}" (${guessed.count} as ${guessed.years})`];
    });
    if (guessed.length > 0)
      doubts.read.push(
        `${t.id}: ${plural(guessed.length, 'column')} with years of two digits that were read as years to come: ${listed(guessed)}. Meant can be a hundred years before.`,
      );
    const mixed = t.names.flatMap((name, i) => {
      const { others, info } = t.column(i);
      return others > 0 && info.type !== 'text' ? [{ others, name: `"${name}" (${others})` }] : [];
    });
    if (mixed.length > 0)
      doubts.cells.push(
        `${t.id}: ${plural(
          mixed.reduce((n, m) => n + m.others, 0),
          'cell is',
          'cells are',
        )} of another kind than the rest of the column: ${listed(mixed.map((m) => m.name))}.`,
      );
    const span = spanOf(t.range, t.below);
    const asides = new Set([...t.asides.values()].flat().map((at) => grid.rowNumber(at)));
    const merged = grid.merges.filter(
      (m) =>
        m.top >= t.range.top + t.headerRows &&
        m.bottom <= span.bottom &&
        m.left >= t.range.left &&
        m.left <= t.range.right &&
        !(m.top === m.bottom && asides.has(m.top)),
    );
    if (merged.length > 0)
      doubts.read.push(
        `${t.id}: ${plural(merged.length, 'merged range')} among the rows. Only the first cell of each has the value.`,
      );
  }
  const { size } = grid.differs;
  if (size > 0)
    doubts.cells.push(
      `${grid.name}: the stored result of ${plural(size, 'sum')} is not what ${size === 1 ? 'its' : 'their'} cells add up to: ${listed(
        [...grid.differs.keys()].slice(0, 6).map((cell) => grid.refOf(cell)),
        5,
      )}. Shown is what the app stored.`,
    );
  if (notOkCells > size)
    doubts.cells.push(
      `${grid.name}: ${plural(notOkCells - size, 'cell')} with an error or without a sure value.`,
    );
  if (grid.uneven.size > 0)
    doubts.rows.push(
      `${grid.name}: ${plural(grid.uneven.size, 'line')} ${grid.uneven.size === 1 ? 'has' : 'have'} more or fewer fields than the others.`,
    );
  if (grid.hidesRows) telling.note(`${grid.name}: the sheet hides every row that it does not list.`);
}

export async function readWhole(book: Book): Promise<Whole> {
  const check = new SumCheck(book);
  const keeps = new Set(book.keeps);
  const telling = new Telling(OF_MAPS);
  telling.note(...book.notes);
  const doubts: Doubts = { file: [...book.doubts], rows: [], totals: [], read: [], cells: [] };
  const sheets: Described[] = [];
  for (const entry of book.entries) {
    const sheet = await book.sheet(entry.name);
    if (sheet === null) continue;
    const { grid, facts } = sheet;
    await check.check(grid);
    const found = tablesOf(book, sheet);
    for (const k of facts.keeps) keeps.add(k);
    const bad = notOk(grid);
    tell(grid, found, bad, doubts, telling);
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
    doubts.cells.push(
      '1 check was not finished: there are more sums than one call works out again. The rest is as the app stored it.',
    );
  for (const claim of OF_MAPS) telling.settle(claim, doubts[claim]);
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
