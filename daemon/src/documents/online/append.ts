import { type RowsPlan, checkBeside, isBetween, planRows, rowAfter, staleTotals } from '../append.ts';
import { short } from '../answer.ts';
import type { AppendRows, DiffLine } from '../edits.ts';
import { DocFault, needsApp, wrong } from '../limits.ts';
import { Follow, filled } from '../patch/follow.ts';
import type { Names } from '../patch/references.ts';
import { letterOf, overlap, refOf } from '../refs.ts';
import { tablesOf } from '../tables.ts';
import type { TableRef } from '../types.ts';
import { MOST_LINES } from '../verify.ts';
import type { Book } from '../xlsx/workbook.ts';
import { changedMeanwhile, checkName } from './cells.ts';
import { handsOut, sendsOf } from './outward.ts';
import { type Holds, type Page, fromRow, holdsOf, lonelySpot, nameOf, pagesOf } from './spots.ts';
import { cellsOf } from './structure.ts';
import { NotInPlace, isExcel } from './excel.ts';
import { type OnlinePlan, type Step, type Watched, checkOpen, formatIn, lookFor, seenAs } from './steps.ts';

/**
 * Adds rows behind the last one of a table, or behind another one of it. New rows are put in and nothing is written into
 * rows that are there, so whatever others add at the same time stays (R-611). The formulas of the row above go on, and
 * those that read all of the data read the new rows too.
 */
export async function planAppend(now: Book, base: Book, change: AppendRows): Promise<OnlinePlan> {
  const first = await planRows(base, change);
  const [was, pages] = [await pagesOf(base), await pagesOf(now)];
  const old = [...was.values()].find((p) => p.name === first.sheet);
  const page = old === undefined ? undefined : pages.get(old.online.id);
  if (old === undefined || page === undefined) throw changedMeanwhile([`the sheet "${first.sheet}" is gone`]);
  checkName(old, page);
  const found =
    now === base
      ? first
      : await planRows(now, {
          ...{ ...change, table: await sameTable(now, page, old, first, change.table) },
          ...(change.after === undefined ? {} : { after: sameRow(page, old, first.last) }),
        });
  // A table that the workbook names grows by its own rows, and only so its sums and its look go on.
  const own = isExcel(now) ? namedIn(found) : null;
  const plan = own === null ? withRoom(found, page) : found;
  const { last, count, left, right, isMoved, table } = plan;
  const top = last + 1;
  const { id } = page.online;
  checkPlace(page, plan);

  const known: Names = {
    ...{ sheets: now.entries.map((e) => e.name.toLowerCase()), names: new Map(), tables: new Map() },
  };
  const index = known.sheets.indexOf(page.name.toLowerCase());
  const follow = new Follow(plan, index, known);
  const [steps, diff, asText]: [Step[], DiffLine[], string[]] = [[], [], []];
  if (isMoved) steps.push({ step: 'insert', sheetId: id, row: top, count, isLikeAbove: true });

  const rows = Array.from({ length: count }, () => [] as { column: number; holds: Holds }[]);
  const line = (row: number, column: number, after: string): void => {
    const name = table.names[column - left];
    diff.push({
      ...{ sheet: page.name, ref: refOf(row, column), before: '', after: short(after, 200) },
      ...(name === undefined ? {} : { column: short(name, 80) }),
      row: `new row ${row - last}`,
    });
  };
  for (const { row, column, value } of plan.cells) {
    const at = nameOf(page, row, column);
    if (page.at(last, column).startsWith('w:'))
      throw wrong(`the column of ${at} is filled by the formula of another cell. Leave it out`);
    const holds = holdsOf(value, at);
    const format = formatIn(table, column);
    const above = page.grid.find(last, column);
    const isLikeAbove = (isMoved || own !== null) && above >= 0;
    const look = lookFor(value, isLikeAbove ? page.grid.format(above) : null, format);
    const put = { step: 'put', sheetId: id, row, column, holds } as const;
    steps.push(look === undefined ? put : { ...put, look });
    rows[row - top]?.push({ column, holds });
    if (typeof value === 'string' && value.startsWith('=')) asText.push(at);
    line(row, column, seenAs(value, format));
  }
  const carried = plan.carried.map((column) => {
    const what = nameOf(page, last, column);
    try {
      const [own, at] = [page.at(last, column).slice(3), { sheet: index, row: last, column }];
      const text = follow.isParted(own, at) ? follow.apart(own, at, what) : follow.cell(own, at, what);
      return { column, own: text };
    } catch (e) {
      if (!(e instanceof DocFault)) throw e;
      throw needsApp(`nobody can say here how the formula in ${what} goes on in new rows`);
    }
  });
  for (let row = top; row < top + count; row++)
    for (const { column, own } of carried) {
      const holds = `f:=${filled(own, index, known, row - last, 0)}`;
      steps.push({ step: 'put', sheetId: id, row, column, holds });
      rows[row - top]?.push({ column, holds });
      line(row, column, holds.slice(2));
    }

  if (own !== null) {
    const isLooked = steps.some((s) => s.step === 'put' && s.look !== undefined);
    if (isLooked) throw new NotInPlace('a new day would stand there as a number');
    const cells = rows.map((row) => {
      const at = new Map(row.map((c) => [c.column, c.holds]));
      return Array.from({ length: right - left + 1 }, (_, i) => at.get(left + i) ?? '');
    });
    steps.splice(0, steps.length, { step: 'add', sheetId: id, table: own, row: top, left, rows: cells });
  }

  const longer = isBetween(plan)
    ? partedBy(page, index, known, plan, follow)
    : longerIn(pages, known, plan, follow);
  for (const x of longer) {
    steps.push({
      step: 'put',
      sheetId: x.page.online.id,
      row: x.row,
      column: x.column,
      holds: `f:=${x.next}`,
    });
    diff.push({
      ...{ sheet: x.page.name, ref: refOf(x.row, x.column) },
      ...{ before: short(`=${x.own}`, 200), after: short(`=${x.next}`, 200) },
    });
  }
  const distinct = new Map<string, { row: (typeof rows)[number]; n: number }>();
  for (const row of rows) {
    row.sort((a, b) => a.column - b.column);
    const typed = row.filter((c) => !c.holds.startsWith('f:'));
    const key = JSON.stringify(typed);
    const same = distinct.get(key);
    if (same === undefined) distinct.set(key, { row: typed, n: 1 });
    else same.n += 1;
  }
  const kinds = [...distinct.values()];
  const formulas = (rows[0] ?? []).flatMap(({ column, holds }) =>
    holds.startsWith('f:') ? [{ column, reads: fromRow(holds, top) }] : [],
  );
  // A table of a workbook takes the whole rows, and they cannot go again without what stands beside them.
  const isBeside =
    own !== null &&
    Array.from({ length: count }, (_, i) => cellsOf(page, [{ row: top + i, count: 1 }])).some((all) =>
      all.some((c) => c.column < left || c.column > right),
    );
  const watched: Watched[] = [
    {
      ...{ is: 'rows', name: `${page.name}!${top}:${top + count - 1}`, sheetId: id, top },
      ...{ rows: kinds.map((k) => k.row), wanted: kinds.map((k) => k.n) },
      ...{ had: kinds.map((k) => countRows(page, k.row)), formulas },
      ...(isMoved || own !== null ? {} : { within: { left, right } }),
    },
    ...longer.map(({ page: at, from, row, column, own: old, next, back }): Watched => ({
      ...{ is: 'cell', name: nameOf(at, row, column), before: `f:=${old}`, after: `f:=${next}` },
      spot: { ...lonelySpot(at, from, column), row },
      ...(row === from ? {} : { was: from }),
      // Where no row goes again, none of these gets shorter by itself.
      ...(back === undefined && (isMoved || own !== null)
        ? { follows: true }
        : { back: { holds: `f:=${back ?? old}`, row: from } }),
    })),
  ];
  const sends = new Set(sendsOf(pages));
  for (const { column, own } of carried)
    for (const by of handsOut(own)) sends.add(`${nameOf(page, top, column)} (${by})`);
  return {
    ...{ steps, watched, asText, diff: diff.slice(0, MOST_LINES), counts: { cells: diff.length } },
    guard: ['append', id, table.names, rows.map((r) => r.map((c) => [c.column, plainHolds(c.holds)]))],
    ...{ stale: staleTotals(plan), sends: [...sends], canUndo: !isBeside },
    notes: [
      ...notesOf(now, page, plan, right),
      ...(isBeside
        ? ['Something stands beside the new rows, so undo could not take them out again and is not offered']
        : []),
    ],
  };
}
/** The text of a formula has the number of its row, which is another one when somebody has added rows before. */
export const plainHolds = (h: Holds): Holds => (h.startsWith('f:') ? 'f:' : h);

/** So many rows of the sheet hold all of this. */
export function countRows(page: Page, row: readonly { column: number; holds: Holds }[]): number {
  const [first, ...rest] = row;
  if (first === undefined) return 0;
  return page
    .rowsWith(first.column, first.holds)
    .filter((r) => rest.every((c) => page.at(r, c.column) === c.holds)).length;
}

/** The table that was read, as it stands now: with the same names in the same columns. */
async function sameTable(
  now: Book,
  page: Page,
  old: Page,
  { table, end: last }: RowsPlan,
  ref: TableRef,
): Promise<TableRef> {
  if (typeof ref === 'string') {
    const sheet = await now.sheet(page.name);
    const all = sheet === null ? [] : tablesOf(now, sheet).tables;
    const same = all.filter(
      (t) =>
        t.range.left === table.range.left &&
        t.names.length === table.names.length &&
        t.names.every((n, i) => n === table.names[i]),
    );
    const [only] = same;
    if (only !== undefined && same.length === 1) return only.id;
    throw changedMeanwhile([`the table ${table.id} has other columns or another place`]);
  }
  // A range that somebody has stated is that one only while its end is where it was.
  const row = page.follows(old, last);
  const [a, b] = [old.print(last + 1), row === null ? null : page.print(row + 1)];
  if (row === null || a !== b) throw changedMeanwhile([`the end of ${ref.range} is not what it was`]);
  const by = row - last;
  const { top, bottom, left, right } = table.range;
  return { ...ref, sheet: page.name, range: `${letterOf(left)}${top + by}:${letterOf(right)}${bottom + by}` };
}

/** The row behind which new ones go, as it stands now. */
function sameRow(page: Page, old: Page, after: number): number {
  const row = page.follows(old, after);
  if (row === null) throw changedMeanwhile([`row ${after} of "${old.name}" is not where it was`]);
  return row;
}

/** New rows are put in, unless that tears apart what stands beside the table and there is room under it. */
function withRoom(plan: RowsPlan, page: Page): RowsPlan {
  if (plan.isMoved) return plan;
  try {
    checkBeside(plan);
  } catch (e) {
    if (!(e instanceof DocFault)) throw e;
    if (plan.last + plan.count > page.online.rows) throw e;
    return plan;
  }
  return { ...plan, isMoved: true };
}
/** The name of the table, where new rows can be added at its end and nothing else moves. Null: it has none. */
function namedIn(plan: RowsPlan): string | null {
  const { table, last, isMoved } = plan;
  // Rows that are put in between its own ones belong to it by that.
  if (table.kind !== 'named' || isBetween(plan)) return null;
  if (isMoved || table.range.bottom !== last)
    throw new NotInPlace('a total, or something else, stands right under the rows of the table');
  return table.id;
}
function checkPlace(page: Page, { last, count, left, right, isMoved }: RowsPlan): void {
  for (let column = left; column <= right; column++)
    for (const row of isMoved ? [last] : [last, last + 1, last + count]) checkOpen(page, row, column);
  const end = { top: last, bottom: isMoved ? last : last + count, left, right };
  if (page.grid.merges.some((m) => overlap(m, end) !== null))
    throw needsApp('merged cells stand where the new rows go');
}

interface Longer {
  page: Page;
  /** Its row now, and once the new rows are in. */
  from: number;
  row: number;
  column: number;
  own: string;
  next: string;
  /** What undo writes: what the service has made of `own` while the new rows are there. */
  back?: string;
}
/**
 * Formulas of the table that read a row by how far away it is, across the new ones, as a balance reads the row above. The
 * service lets them read the old row. They go on through the new ones where that is sure, as in a file here (rule 15a).
 */
function partedBy(page: Page, sheet: number, known: Names, plan: RowsPlan, follow: Follow): Longer[] {
  const out: Longer[] = [];
  for (const [cell, own] of page.grid.formulas) {
    const [column, from] = [page.grid.columnOf(cell), Number(/\d+$/.exec(page.grid.refOf(cell))?.[0])];
    const [at, what] = [{ sheet, row: from, column }, nameOf(page, from, column)];
    let isParted: boolean;
    try {
      isParted = follow.isParted(own, at);
    } catch (e) {
      if (e instanceof DocFault) continue;
      throw e;
    }
    if (!isParted) continue;
    const above = page.at(plan.last, column);
    if (!above.startsWith('f:') || filled(above.slice(3), sheet, known, from - plan.last, 0) !== own)
      throw needsApp(
        `the new rows would stand between ${what} and a row that its formula reads, and nobody can say whether it should read them instead`,
      );
    checkOpen(page, from, column);
    const next = follow.apart(own, at, what);
    out.push({ page, from, row: rowAfter(plan, from), column, own, next, back: follow.cell(own, at, what) });
  }
  return out;
}
/** Formulas that read all of the data and have to read the new rows. What only goes down, the service does by itself. */
function longerIn(pages: ReadonlyMap<number, Page>, known: Names, plan: RowsPlan, follow: Follow): Longer[] {
  const index = known.sheets.indexOf(plan.sheet.toLowerCase());
  // With a table that has no columns no reference takes anything in, whichever cell holds it.
  const down = new Follow({ ...plan, left: Infinity, right: 0 }, index, known);
  const out: Longer[] = [];
  for (const page of pages.values()) {
    const sheet = known.sheets.indexOf(page.name.toLowerCase());
    for (const [cell, own] of page.grid.formulas) {
      const [column, from] = [page.grid.columnOf(cell), Number(/\d+$/.exec(page.grid.refOf(cell))?.[0])];
      const [at, what] = [{ sheet, row: from, column }, nameOf(page, from, column)];
      let next: string;
      try {
        next = follow.cell(own, at, what);
        if (next === down.cell(own, at, what)) continue;
      } catch (e) {
        // Google itself moves what it reads. Whether it should read more is said in the notes.
        if (e instanceof DocFault) continue;
        throw e;
      }
      checkOpen(page, from, column);
      out.push({ page, from, row: sheet === index ? rowAfter(plan, from) : from, column, own, next });
    }
  }
  return out;
}

function notesOf(now: Book, page: Page, plan: RowsPlan, right: number): string[] {
  const { last, table, isMoved } = plan;
  const out: string[] = [];
  // What holds the row above and the row below holds the new ones, too.
  if (isBetween(plan)) return out;
  if (!isMoved) out.push('Something stands beside the table, so the rows go into the empty ones under it');
  if (table.kind === 'named')
    out.push(`Look whether the table "${table.id}" at the service goes on to the new rows`);
  const names = [...(now.ranges ?? [])].filter(
    (r) => r.sheetId === page.online.id && r.at.bottom === last && r.at.top < last && r.at.left <= right,
  );
  if (names.length > 0)
    out.push(
      `These names end above the new rows: ${names
        .slice(0, 10)
        .map((n) => n.name)
        .join(', ')}`,
    );
  if (now.keeps.has('charts')) out.push('A chart may not show the new rows until its range is set again');
  return out;
}
