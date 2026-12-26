import { short } from '../answer.ts';
import { type Structure, rowsIn } from '../edits.ts';
import { DocFault, needsApp, wrong } from '../limits.ts';
import { endsOf, inOrder, joined } from '../patch/follow.ts';
import { type Names, type Reference, references, rewritten } from '../patch/references.ts';
import { letterOf, rangeText } from '../refs.ts';
import { MOST_LINES } from '../verify.ts';
import type { Book } from '../xlsx/workbook.ts';
import { changedMeanwhile, checkName } from './cells.ts';
import { inWords, lostWith } from './lost.ts';
import { sendsOf } from './outward.ts';
import { markOf } from './paired.ts';
import { type Page, type Pages, lonelySpot, nameOf, pagesOf } from './spots.ts';
import {
  type KeptCell,
  type OnlinePlan,
  type Run,
  type Shorter,
  type Step,
  type Watched,
  checkOpen,
} from './steps.ts';

/** Cells of rows that are kept for undo, and their letters in all. */
const [MOST_KEPT, MOST_LETTERS] = [2_000, 1_000_000];
/** So many rows around the place say later whether it was done. */
const AROUND = 20;

/** What only a service does: empty rows between others, and rows that go by their numbers (rule 31). */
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
  checkName(old, page);
  const [both, rows] = [{ now, page, old, pages }, rowsIn(change.at)];
  return change.kind === 'insert_rows' ? putIn(both, rows) : takeOut(both, rows);
}
interface Both {
  now: Book;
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
/** Of rows without a print: in which columns they have formulas. */
export const formsOf = (page: Page, from: number, to: number): string[] =>
  printsOf(page, from, to).map((print, i) => (print === '' ? markOf(page, from + i) : ''));
/** Whether a stretch of rows from `top` on ends with the last one of the sheet. */
export const lastOf = (page: Page, top: number, rows: readonly string[]): { isLast?: true } =>
  top + rows.length > page.bottom ? { isLast: true } : {};
/** The same of rows that go or move, with their formulas. */
export const wholesOf = (page: Page, from: number, to: number): string[] =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => page.whole(from + i));
export const plain = (o: { pages: Pages }): Pick<OnlinePlan, 'asText' | 'stale' | 'sends'> => ({
  ...{ asText: [], stale: [], sends: sendsOf(o.pages) },
});
export const inRows = (from: number, count: number): string =>
  count === 1 ? `${from}:${from}` : `${from}:${from + count - 1}`;
export const namesOf = (runs: readonly Run[]): string =>
  `${runs
    .slice(0, 10)
    .map((r) => inRows(r.row, r.count))
    .join(', ')}${runs.length > 10 ? ' and more' : ''}`;

/** What rows hold, without what the formula of another cell fills. */
export function cellsOf(page: Page, runs: readonly Run[]): KeptCell[] {
  const out: KeptCell[] = [];
  const [{ used }, first] = [page.grid, runs[0]?.row ?? 1];
  if (used !== null)
    for (const { row, count } of runs)
      page.grid.each({ ...used, top: row, bottom: row + count - 1 }, (_, r, column) => {
        const holds = page.at(r, column);
        if (holds !== '' && !holds.startsWith('w:')) out.push({ row: r - first, column, holds });
      });
  return out;
}
/** Rows that go: from the bottom up, so that none of them has another number when its turn comes. */
export const deletesOf = (runs: readonly Run[], sheetId: number): Step[] =>
  runs.toReversed().map(({ row, count }) => ({ step: 'delete', sheetId, row, count }));
export const canKeep = (cells: readonly KeptCell[]): boolean =>
  cells.length <= MOST_KEPT && cells.reduce((n, c) => n + c.holds.length, 0) <= MOST_LETTERS;

type Block = Extract<Watched, { is: 'block' }>;
/**
 * Rows that go, with all that undo needs to bring them back. It cannot where a formula reads nothing else (`broken`), or
 * where a name or a table ends in one of them (`ends`), for the service never makes those longer again.
 */
export function taken(
  now: Book,
  pages: Pages,
  page: Page,
  runs: Run[],
): { watched: Block; cells: KeptCell[]; broken: string[]; ends: string[]; lost: string[]; spills: string[] } {
  const [first, last] = [runs[0], runs.at(-1)];
  const top = Math.max(1, (first?.row ?? 1) - 1);
  const end = (last?.row ?? 1) + (last?.count ?? 1) - 1;
  const before = printsOf(page, top, Math.max(end, Math.min(page.bottom, end + AROUND)));
  const gone = new Set(runs.flatMap((r) => Array.from({ length: r.count }, (_, i) => r.row + i)));
  const cells = cellsOf(page, runs);
  const { broken, shorter } = readersOf(now, pages, page, gone);
  const isEnd = ({ top: a, bottom: b }: { top: number; bottom: number }): boolean =>
    gone.has(a) || gone.has(b);
  const ends = [
    ...(now.ranges ?? []).filter((r) => r.sheetId === page.online.id && isEnd(r.at)),
    ...now.tables.filter((t) => t.sheet === page.name && isEnd(t.range)),
  ].map((x) => x.name);
  const lost = lostWith(page, runs);
  const canUndo = canKeep(cells) && broken.length === 0 && ends.length === 0 && lost.length === 0;
  const spills = runs.flatMap(({ row, count }) =>
    cells.flatMap((c) => {
      const at = (first?.row ?? 1) + c.row;
      const isIn = at >= row && at < row + count && c.holds.startsWith('f:');
      return isIn && page.online.filled.has(page.grid.find(row + count, c.column))
        ? [nameOf(page, at, c.column)]
        : [];
    }),
  );
  const forms = formsOf(page, top, top + before.length - 1);
  const stay = (all: readonly string[]): string[] => all.filter((_, i) => !gone.has(top + i));
  const watched: Block = {
    ...{ is: 'block', name: `${page.name}!${namesOf(runs)}`, sheetId: page.online.id, top, before },
    ...{ after: stay(before), back: { put: 'in', runs } },
    ...{ ...lastOf(page, top, before), forms: { before: forms, after: stay(forms) } },
    ...(canUndo ? { gone: cells, shorter } : {}),
  };
  return { watched, cells, broken, ends, lost, spills };
}
export const toldOf = ({ broken, ends, watched, lost, spills }: ReturnType<typeof taken>): string[] => [
  ...(spills.length === 0
    ? []
    : [
        `These formulas go, and the cells below that they fill will be empty: ${spills.slice(0, 20).join(', ')}`,
      ]),
  ...inWords(lost),
  ...(broken.length === 0
    ? []
    : [`These formulas read only cells that go, and will show an error: ${broken.slice(0, 20).join(', ')}`]),
  ...(ends.length === 0
    ? []
    : [
        `These names or tables end in a row that goes, so undo cannot bring it back: ${ends.slice(0, 20).join(', ')}`,
      ]),
  ...(watched.gone === undefined ? [] : [VALUES_ONLY]),
];
const VALUES_ONLY = 'Undo puts back what the rows held, without their colours, borders and heights';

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
  const forms = formsOf(page, top, to);
  const withNew = (all: readonly string[]): string[] => [
    ...[...all.slice(0, row - top), ...Array<string>(count).fill('')],
    ...all.slice(row - top),
  ];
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
        ...{ before, after: withNew(before), back: { put: 'out', runs: [{ row, count }] } },
        ...{ ...lastOf(page, top, before), forms: { before: forms, after: withNew(forms) } },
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
  // Rows with nothing but formulas go by the row above them, as empty ones do.
  const found = page.follows(old, from + (full ?? 0));
  const row = found === null ? null : found - (full ?? 0);
  const wanted = wholesOf(old, from, from + count - 1);
  if (row === null || row < 1 || wholesOf(page, row, row + count - 1).some((p, i) => p !== wanted[i]))
    throw changedMeanwhile([`rows ${inRows(from, count)} of "${old.name}" do not hold what they held`]);
  const last = row + count - 1;
  checkMerges(page, row, last);
  checkRows(page, row, last);
  if (count >= page.online.rows) throw needsApp('a sheet keeps at least one row');

  const goes = taken(now, pages, page, [{ row, count }]);
  const { cells, watched } = goes;
  const diff = cells.slice(0, MOST_LINES).map((c) => ({
    ...{ sheet: page.name, ref: `${letterOf(c.column)}${row + c.row}` },
    ...{ before: short(page.grid.shown(page.grid.find(row + c.row, c.column)), 200), after: '(gone)' },
  }));
  if (diff.length === 0)
    diff.push({ sheet: page.name, ref: inRows(row, count), before: 'empty rows', after: '(gone)' });
  return {
    ...{ steps: deletesOf(watched.back.runs, page.online.id), watched: [watched], diff },
    ...{ counts: { cells: Math.max(1, cells.length) }, guard: ['delete', page.online.id, wanted] },
    ...{ ...plain(o), canUndo: watched.gone !== undefined, notes: toldOf(goes) },
  };
}

interface Reader {
  page: Page;
  row: number;
  column: number;
  sheet: number;
  formula: string;
  known: Names;
  /** What it reads of our sheet. */
  reads: Reference[];
}
/** The formulas that read our sheet, for as far as they can be read. */
export function* readersOn(now: Book, pages: Pages, on: Page): Generator<Reader> {
  const known: Names = {
    ...{ sheets: now.entries.map((e) => e.name.toLowerCase()), names: new Map(), tables: new Map() },
  };
  const index = known.sheets.indexOf(on.name.toLowerCase());
  for (const page of pages.values()) {
    const sheet = known.sheets.indexOf(page.name.toLowerCase());
    for (const [cell, formula] of page.grid.formulas) {
      let all: Reference[];
      try {
        all = references(formula, sheet, known);
      } catch {
        // Nobody can say what it reads. The service moves its references as it does for whoever edits by hand.
        continue;
      }
      const reads = all.filter((r) => r.sheet === index);
      if (reads.length === 0) continue;
      const row = Number(/\d+$/.exec(page.grid.refOf(cell))?.[0]);
      yield { page, row, column: page.grid.columnOf(cell), sheet, formula, known, reads };
    }
  }
}
/** What becomes of the formulas in other rows once these are gone. `broken`: all of a reference lay in them. */
function readersOf(
  now: Book,
  pages: Pages,
  on: Page,
  gone: ReadonlySet<number>,
): { broken: string[]; shorter: Shorter[] } {
  const out: { broken: string[]; shorter: Shorter[] } = { broken: [], shorter: [] };
  const rows = [...gone].sort((a, b) => a - b);
  const up = (row: number): number => row - rows.filter((r) => r < row).length;
  const stays = (row: number, by: 1 | -1): number => {
    let at = row;
    while (gone.has(at)) at += by;
    return at;
  };
  for (const { page, row, column, sheet, formula, known, reads } of readersOn(now, pages, on)) {
    if (page === on && gone.has(row)) continue;
    const name = nameOf(page, row, column);
    if (reads.some((r) => gone.has(r.top) && stays(r.top, 1) > r.bottom)) {
      out.broken.push(name);
      continue;
    }
    if (!reads.some((r) => gone.has(r.top) || gone.has(r.bottom))) continue;
    const index = known.sheets.indexOf(on.name.toLowerCase());
    const next = rewritten(formula, sheet, known, (cells, sheets) => {
      const found = sheets === 'outside' || !sheets.includes(index) ? null : endsOf(cells);
      if (found === null) return cells;
      const { top, bottom } = found.reach;
      return joined(found.ends, inOrder(found.ends, [up(stays(top, 1)), up(stays(bottom, -1))]));
    });
    if (next === formula) continue;
    out.shorter.push({
      ...{ name, before: `f:=${formula}`, after: `f:=${next}` },
      spot: { ...lonelySpot(page, row, column), row: page === on ? up(row) : row },
    });
  }
  return out;
}
