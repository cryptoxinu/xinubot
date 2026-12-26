import { short } from '../answer.ts';
import { type Structure, rowsIn } from '../edits.ts';
import { DocFault, needsApp, wrong } from '../limits.ts';
import { type Names, references } from '../patch/references.ts';
import { letterOf, placeText, rangeText } from '../refs.ts';
import { indexOf, tableBy, unknown } from '../tables.ts';
import { SumCheck } from '../xlsx/check.ts';
import type { Book } from '../xlsx/workbook.ts';
import { changedMeanwhile } from './cells.ts';
import { sendsOf } from './outward.ts';
import { type Page, type Pages, nameOf, pagesOf } from './spots.ts';
import { type KeptCell, type OnlinePlan, type SortStep, type Watched, checkOpen } from './steps.ts';

/** Cells of rows that are kept for undo, and their letters in all. */
const [MOST_KEPT, MOST_LETTERS] = [2_000, 1_000_000];
/** So many rows around the place say later whether it was done. */
const AROUND = 20;

/** What only a service does: empty rows between others, rows that go, and rows in another order (rule 31). */
export async function planStructure(now: Book, base: Book, change: Structure): Promise<OnlinePlan> {
  const [was, pages] = [await pagesOf(base), await pagesOf(now)];
  const old = [...was.values()].find((p) => p.name.toLowerCase() === change.sheet.toLowerCase());
  if (old === undefined)
    throw new DocFault(
      'not_found',
      `there is no sheet "${change.sheet}". There is: ${[...was.values()].map((p) => `"${p.name}"`).join(', ')}`,
    );
  const page = pages.get(old.online.id);
  if (page === undefined) throw changedMeanwhile([`the sheet "${change.sheet}" is gone`]);
  const both = { now, base, page, old, pages };
  switch (change.kind) {
    case 'insert_rows':
      return putIn(both, rowsIn(change.at));
    case 'delete_rows':
      return takeOut(both, rowsIn(change.at));
    case 'sort':
      return sort(both, change);
  }
}
interface Both {
  now: Book;
  base: Book;
  page: Page;
  old: Page;
  pages: Pages;
}

export const printsOf = (
  page: Page,
  from: number,
  to: number,
  of?: { left: number; right: number },
): string[] =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => page.print(from + i, undefined, of));
const plain = (o: { pages: Pages }): Pick<OnlinePlan, 'asText' | 'stale' | 'sends'> => ({
  ...{ asText: [], stale: [], sends: sendsOf(o.pages) },
});
export const inRows = (from: number, count: number): string =>
  count === 1 ? `${from}:${from}` : `${from}:${from + count - 1}`;

/** Refuses to move or part what holds together over the line between two rows. */
export function checkMerges(page: Page, from: number, to: number): void {
  for (const m of page.grid.merges) {
    const isWhole = m.top >= from && m.bottom <= to;
    if (!isWhole && m.top <= to && m.bottom >= from)
      throw needsApp(`the merged cells ${rangeText(m)} on "${page.name}" would be torn apart`);
  }
}
export function checkRows(page: Page, from: number, to: number): void {
  for (const { at, open } of page.online.kept) {
    const isIn = at.top <= to && at.bottom >= from;
    const isOpen = open.some(
      (o) => o.top <= from && o.bottom >= to && o.left <= 1 && o.right >= page.online.columns,
    );
    if (isIn && !isOpen) checkOpen(page, Math.max(at.top, from), at.left);
  }
}

function putIn(o: Both, { from, count }: { from: number; count: number }): OnlinePlan {
  const { page, old } = o;
  if (from > old.online.rows + 1) throw wrong(`"${old.name}" has only ${old.online.rows} rows`);
  // Both rows that they come between have to be there still, beside each other.
  const row = from > old.bottom ? page.bottom + (from - old.bottom) : page.follows(old, from);
  const above = from === 1 ? 0 : page.follows(old, from - 1);
  if (row === null || (from <= old.bottom && above !== row - 1))
    throw changedMeanwhile([`row ${from} of "${old.name}" is not where it was`]);
  if (page.grid.merges.some((m) => m.top < row && m.bottom >= row))
    throw needsApp(`merged cells on "${page.name}" reach over row ${row}`);
  checkRows(page, row, row);
  const [top, to] = [Math.max(1, row - 1), Math.min(page.bottom, row + AROUND)];
  const before = printsOf(page, top, to);
  const after = [...before.slice(0, row - top), ...Array<string>(count).fill(''), ...before.slice(row - top)];
  const rows = inRows(row, count);
  return {
    steps: [
      {
        ...{ step: 'insert', sheetId: page.online.id, row, count },
        // Right under the names of a table they are to look like data, so the row below says how.
        isLikeAbove: row > 1 && page.print(row) === '',
      },
    ],
    watched: [
      {
        ...{ is: 'block', name: `${page.name}!${rows}`, sheetId: page.online.id, top },
        ...{ before, after, back: { put: 'out', row, count } },
      },
    ],
    diff: [
      {
        sheet: page.name,
        ref: rows,
        before: '',
        after: count === 1 ? 'an empty row' : `${count} empty rows`,
      },
    ],
    ...{
      counts: { cells: 1 },
      guard: ['insert', page.online.id, count, old.print(from - 1), old.print(from)],
    },
    ...{ ...plain(o), notes: [], canUndo: true },
  };
}

function takeOut(o: Both, { from, count }: { from: number; count: number }): OnlinePlan {
  const { page, old, pages, now } = o;
  if (from + count - 1 > old.online.rows) throw wrong(`"${old.name}" has only ${old.online.rows} rows`);
  const full = Array.from({ length: count }, (_, i) => i).find((i) => old.print(from + i) !== '');
  const found = full === undefined ? from : page.follows(old, from + full);
  const row = found === null ? null : found - (full ?? 0);
  const wanted = printsOf(old, from, from + count - 1);
  if (row === null || row < 1 || printsOf(page, row, row + count - 1).some((p, i) => p !== wanted[i]))
    throw changedMeanwhile([`rows ${inRows(from, count)} of "${old.name}" do not hold what they held`]);
  const last = row + count - 1;
  checkMerges(page, row, last);
  checkRows(page, row, last);
  if (count >= page.online.rows) throw needsApp('a sheet keeps at least one row');

  const gone: KeptCell[] = [];
  const diff: OnlinePlan['diff'] = [];
  let [letters, cells] = [0, 0];
  const { used } = page.grid;
  if (used !== null)
    page.grid.each({ ...used, top: row, bottom: last }, (cell, r, column) => {
      const holds = page.at(r, column);
      if (holds === '' || holds.startsWith('w:')) return;
      cells += 1;
      letters += holds.length;
      if (cells <= MOST_KEPT) gone.push({ row: r - row, column, holds });
      if (diff.length < MOST_SHOWN)
        diff.push({
          ...{ sheet: page.name, ref: `${letterOf(column)}${r}` },
          ...{ before: short(page.grid.shown(cell), 200), after: '(gone)' },
        });
    });
  if (diff.length === 0)
    diff.push({ sheet: page.name, ref: inRows(row, count), before: 'empty rows', after: '(gone)' });
  const broken = readersOf(now, pages, page, row, last);
  const canUndo = cells <= MOST_KEPT && letters <= MOST_LETTERS && broken.length === 0;
  const top = Math.max(1, row - 1);
  const before = printsOf(page, top, Math.min(Math.max(page.bottom, last), last + AROUND));
  const after = [...before.slice(0, row - top), ...before.slice(last - top + 1)];
  const watched: Watched = {
    ...{ is: 'block', name: `${page.name}!${inRows(row, count)}`, sheetId: page.online.id, top },
    ...{ before, after, back: { put: 'in', row, count } },
    ...(canUndo ? { gone } : {}),
  };
  return {
    ...{ steps: [{ step: 'delete', sheetId: page.online.id, row, count }], watched: [watched], diff },
    ...{ counts: { cells: Math.max(1, cells) }, guard: ['delete', page.online.id, wanted] },
    ...{ ...plain(o), canUndo },
    notes: [
      ...(broken.length === 0
        ? []
        : [
            `These formulas read only cells that go, and will show an error: ${broken.slice(0, 20).join(', ')}`,
          ]),
      ...(canUndo ? ['Undo puts back what the rows held, without their colours and borders'] : []),
    ],
  };
}
const MOST_SHOWN = 200;

/** Formulas outside of these rows that read a reference which lies in them as a whole. */
function readersOf(now: Book, pages: Pages, on: Page, from: number, to: number): string[] {
  const known: Names = {
    ...{ sheets: now.entries.map((e) => e.name.toLowerCase()), names: new Map(), tables: new Map() },
  };
  const index = known.sheets.indexOf(on.name.toLowerCase());
  const out: string[] = [];
  for (const page of pages.values()) {
    const sheet = known.sheets.indexOf(page.name.toLowerCase());
    for (const [cell, formula] of page.grid.formulas) {
      const place = page.grid.refOf(cell);
      const row = Number(/\d+$/.exec(place)?.[0]);
      if (page === on && row >= from && row <= to) continue;
      try {
        const reads = references(formula, sheet, known);
        if (reads.some((r) => r.sheet === index && r.top >= from && r.bottom <= to))
          out.push(placeText(page.name, place));
      } catch {
        // Nobody can say what it reads. The service moves its references as it does for whoever edits by hand.
      }
    }
  }
  return out;
}

async function sort(o: Both, { at, by }: Structure): Promise<OnlinePlan> {
  const { base, page, old } = o;
  if (at === undefined || by === undefined)
    throw wrong(
      'to sort, give the id of the table in `at` and the name of a column in `by`, with " desc" behind it for the largest first',
    );
  const table = await tableBy(base, at, new SumCheck(base));
  if (table.grid.name !== old.name) throw wrong(`the table ${table.id} is on another sheet`);
  const { name, isDown } = orderOf(table.names, by);
  const i = indexOf(table, name);
  if (i < 0) throw unknown(table, name);
  const rows = table.rows.map((r) => table.grid.rowNumber(r));
  const [top, bottom] = [rows[0] ?? 0, rows.at(-1) ?? 0];
  if (table.unsure.length > 0 || table.maybeRows.length > 0 || rows.length !== bottom - top + 1)
    throw needsApp(
      `${table.id} has totals, remarks or blank rows among its data, or it is not sure that it has none, so nobody can say here which rows to sort`,
    );
  if (rows.length < 2) throw wrong(`${table.id} has no two rows to sort`);
  if (rows.length > LIMIT_SORTED) throw needsApp(`${table.id} has more than ${LIMIT_SORTED} rows`);
  const { left, right } = table.range;
  // Somebody may have added a row or changed one: then these are not the rows that were looked at.
  const before = printsOf(old, top, bottom, { left, right });
  if (printsOf(page, top - 1, bottom + 1).join() !== printsOf(old, top - 1, bottom + 1).join())
    throw changedMeanwhile([`${table.id} does not hold what it held`]);
  checkMerges(page, top, bottom);
  checkRows(page, top, bottom);
  const column = left + i;
  const step: SortStep = { step: 'sort', sheetId: page.online.id, top, bottom, left, right, column, isDown };
  const cells: KeptCell[] = [];
  let [isPlain, letters] = [true, 0];
  page.grid.each({ top, bottom, left, right }, (_, row, c) => {
    const holds = page.at(row, c);
    if (holds.startsWith('f:') || holds.startsWith('w:')) isPlain = false;
    letters += holds.length;
    if (holds !== '') cells.push({ row: row - top, column: c, holds });
  });
  const canUndo = isPlain && letters <= MOST_LETTERS && (bottom - top + 1) * (right - left + 1) <= MOST_KEPT;
  const range = `${nameOf(page, top, left)}:${letterOf(right)}${bottom}`;
  return {
    steps: [step],
    watched: [{ is: 'sorted', name: range, step, before, ...(canUndo ? { cells } : {}) }],
    diff: [
      {
        ...{ sheet: page.name, ref: `${letterOf(left)}${top}:${letterOf(right)}${bottom}`, before: '' },
        after: `sorted by "${short(name, 80)}", ${isDown ? 'the largest or last' : 'the smallest or first'} on top`,
      },
    ],
    ...{ counts: { cells: 1 }, guard: ['sort', page.online.id, column, isDown, before] },
    ...{ ...plain(o), canUndo },
    notes: canUndo
      ? []
      : ['Undo cannot bring the old order back. The history of versions at the service has it'],
  };
}
const LIMIT_SORTED = 20_000;

/** A column may itself be called "Price desc". */
function orderOf(names: readonly string[], by: string): { name: string; isDown: boolean } {
  const has = (n: string): boolean => names.some((x) => x.toLowerCase() === n.trim().toLowerCase());
  const m = /^(.*\S)\s+(asc|desc|ascending|descending)$/i.exec(by.trim());
  if (has(by) || m === null) return { name: by.trim(), isDown: false };
  return { name: m[1] ?? '', isDown: /^desc/i.test(m[2] ?? '') };
}
