import { place, placeIn, tokensOf } from './answer.ts';
import type { Grid } from './grid.ts';
import { MAP_TOKENS } from './limits.ts';
import { cellsOf, placeText, rangeText } from './refs.ts';
import { type Found, type Table, infoOf, tablesOf } from './tables.ts';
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
  warnings: string[];
}

const LISTED = 5;
const list = (texts: readonly string[]): string =>
  texts.length <= LISTED
    ? texts.join(', ')
    : `${texts.slice(0, LISTED).join(', ')} and ${texts.length - LISTED} more`;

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

/** Texts that a reader has to know before a question about this sheet. */
function warningsOf(grid: Grid, { tables, loose }: Found): string[] {
  const texts: string[] = [];
  if (loose.length > 0)
    texts.push(
      `${list(loose.map((r) => placeText(grid.name, rangeText(r))))}: numbers without a row of names above them. They are in no table; give a range to read them.`,
    );
  for (const t of tables) {
    const down = grid.merges.filter(
      (m) =>
        m.bottom > m.top &&
        m.top >= t.range.top + t.headerRows &&
        m.bottom <= t.range.bottom &&
        m.left >= t.range.left &&
        m.left <= t.range.right,
    );
    if (down.length > 0)
      texts.push(
        `${t.id}: ${down.length} merged ranges go over several rows. Only the first row of each has the value.`,
      );
  }
  const old = [...grid.differs.keys()].slice(0, LISTED);
  if (old.length > 0)
    texts.push(
      `${grid.name}: the stored result of ${grid.differs.size} sums is not the sum of their cells. sample shows what code worked out.`,
    );
  return texts;
}

export async function readWhole(book: Book): Promise<Whole> {
  const check = new SumCheck(book);
  const keeps = new Set(book.keeps);
  const warnings = [...book.warnings];
  const sheets: Described[] = [];
  for (const entry of book.entries) {
    const sheet = await book.sheet(entry.name);
    if (sheet === null) continue;
    const { grid, facts } = sheet;
    await check.check(grid);
    const found = tablesOf(book, sheet);
    for (const k of facts.keeps) keeps.add(k);
    warnings.push(...warningsOf(grid, found));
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
        ...{ formulas: grid.formulas.size, notOk: notOk(grid) },
      },
    });
  }
  if (!check.isWhole)
    warnings.push('There are more sums than one call works out again. The rest is as the app stored it.');
  return { sheets, keeps: [...keeps].sort(), warnings };
}

const MOST_WARNINGS = 400;
/** The warnings, as many as fit beside the map. */
function warningsIn(all: readonly string[]): string[] {
  let left = MOST_WARNINGS;
  const kept = all.filter((w) => (left -= tokensOf(w)) >= 0);
  return kept.length === all.length
    ? kept
    : [...kept, `${all.length - kept.length} more warnings did not fit.`];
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
    ...{ sheets: [], keeps: whole.keeps, warnings: from === null ? warningsIn(whole.warnings) : [] },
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
