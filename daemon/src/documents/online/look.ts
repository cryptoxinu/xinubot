import type { Json } from '@xinu/proto';
import { short } from '../answer.ts';
import { DocFault, needsApp } from '../limits.ts';
import { letterOf } from '../refs.ts';
import { MOST_LINES } from '../verify.ts';
import type { Book } from '../xlsx/workbook.ts';
import { countRows, plainHolds } from './append.ts';
import { cellsBack } from './cells.ts';
import { backSoFar, downBy, shorterNow } from './half.ts';
import { hasMarks } from './lost.ts';
import { isInOrder } from './order.ts';
import { sendsOf } from './outward.ts';
import { type Holds, type Page, type Pages, fromRow, pagesOf, rowOf } from './spots.ts';
import {
  type KeptCell,
  type Looked,
  type OnlinePlan,
  type Run,
  type State,
  type Step,
  type Watched,
  checkOpen,
} from './steps.ts';
import { cellsOf, checkRows, deletesOf, inRows, printsOf, taken } from './structure.ts';

type Rows = Extract<Watched, { is: 'rows' }>;
type Block = Extract<Watched, { is: 'block' }>;
type Sorted = Extract<Watched, { is: 'sorted' }>;

const isSame = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const inRange = (page: Page, { top, bottom, left, right }: Sorted['step']): string[] =>
  printsOf(page, top, bottom, { left, right });

const rowsIn = ({ top, bottom }: Sorted['step']): number[] =>
  Array.from({ length: bottom - top + 1 }, (_, i) => top + i);

function stateOf(pages: Pages, w: Watched): State {
  const page = pages.get(w.is === 'cell' ? w.spot.sheetId : w.is === 'sorted' ? w.step.sheetId : w.sheetId);
  if (page === undefined) return 'gone';
  switch (w.is) {
    case 'cell': {
      const row = rowOf(page, w.spot);
      if (row === null) return 'gone';
      const is = page.at(row, w.spot.column);
      return is === w.after ? 'after' : is === w.before ? 'before' : 'other';
    }
    case 'rows': {
      const more = w.rows.map((row, i) => countRows(page, row) - (w.had[i] ?? 0));
      if (more.every((n, i) => n >= (w.wanted[i] ?? 1))) return 'after';
      return more.every((n) => n <= 0) ? 'before' : 'other';
    }
    case 'gone': {
      const less = w.rows.map((print, i) => (w.had[i] ?? 0) - page.rowsLike(print).length);
      if (less.every((n, i) => n >= (w.wanted[i] ?? 1))) return 'after';
      return less.every((n) => n <= 0) ? 'before' : 'other';
    }
    case 'block': {
      const now = (all: readonly string[]): string[] =>
        printsOf(page, w.top, w.top + all.length - 1, w.within);
      if (isSame(now(w.after), w.after)) return 'after';
      return isSame(now(w.before), w.before) ? 'before' : 'other';
    }
    case 'sorted': {
      const now = inRange(page, w.step);
      if (w.order !== undefined && isSame(now, w.order)) return 'after';
      const old = w.stay ?? w.before;
      const isOld = isSame(now, old);
      // The same rows are not yet the order: a service may have taken out some and then sorted none.
      const isAll = w.order === undefined && isSame(now.toSorted(), old.toSorted());
      if (isAll && isInOrder(page, rowsIn(w.step), w.step.by, isOld)) return 'after';
      return isOld || isSame(now, w.before) ? 'before' : 'other';
    }
  }
}

/** Whether what an edit was to do is there. It is asked right after a batch, and when its answer was lost. */
export async function lookAt(now: Book, all: readonly Watched[]): Promise<Looked[]> {
  const pages = await pagesOf(now);
  return all.map((w) => ({ name: w.name, state: stateOf(pages, w) }));
}

/** What an edit wrote goes back to what stood there before, wherever nobody has changed it since (rule 32). */
export async function planBack(now: Book, all: readonly Watched[]): Promise<OnlinePlan> {
  const pages = await pagesOf(now);
  const cells = all.flatMap((w) => (w.is === 'cell' && w.follows !== true ? [w] : []));
  const { left, ...out } = await cellsBack(now, pages, cells);
  // Whoever wants the edit again after its undo could not have such a formula: it would have to be written after the rows.
  const isEnded = cells.some((c) => c.back !== undefined);
  const [steps, watched, diff, guard]: [Step[], Watched[], OnlinePlan['diff'], Json[]] = [
    ...([out.steps, out.watched, out.diff, out.guard] as const),
  ];
  for (const w of all) {
    if (w.is === 'cell' || w.is === 'gone') continue;
    const page = pages.get(w.is === 'sorted' ? w.step.sheetId : w.sheetId);
    const one =
      page === undefined
        ? null
        : w.is === 'rows'
          ? rowsOut(now, pages, page, w)
          : w.is === 'block'
            ? blockBack(now, pages, page, w, left)
            : sortedBack(page, w);
    if (one === null) {
      left.push(`${w.name}: somebody has changed these rows since, or moved them`);
      continue;
    }
    if (one.steps.length === 0) continue;
    steps.push(...one.steps);
    watched.push(one.watched);
    diff.push(...one.diff);
    guard.push(one.guard);
  }
  if (steps.length === 0)
    throw new DocFault(
      'conflict',
      left.length === 0
        ? 'the sheet holds what it held before this edit already'
        : `nothing of this edit can be taken back: ${left.slice(0, 10).join('; ')}. The history of versions at the service has the sheet as it was`,
    );
  return {
    ...{ steps, watched, diff: diff.slice(0, MOST_LINES), counts: { cells: diff.length }, guard },
    ...{ stale: [], sends: sendsOf(pages), asText: [], canUndo: !isEnded && watched.every(hasBack) },
    notes: left.length === 0 ? [] : [`These stay as they are: ${left.slice(0, 20).join('; ')}`],
  };
}

const hasBack = (w: Watched): boolean =>
  w.is !== 'block' || (w.within === undefined && (w.back.put === 'out' || w.gone !== undefined));

interface Back {
  steps: Step[];
  watched: Watched;
  diff: OnlinePlan['diff'];
  guard: Json;
}
function takenOut(now: Book, pages: Pages, page: Page, runs: Run[]): Back {
  for (const { row, count } of runs) checkRows(page, row, row + count - 1);
  const { watched, cells } = taken(now, pages, page, runs);
  const first = runs[0]?.row ?? 1;
  const isOf = ({ row, count }: Run, c: KeptCell): boolean =>
    first + c.row >= row && first + c.row < row + count;
  return {
    ...{ steps: deletesOf(runs, watched.sheetId), watched },
    diff: runs.map((r) => ({
      ...{ sheet: page.name, ref: inRows(r.row, r.count), after: '(gone)' },
      before: wordsOf(cells.filter((c) => isOf(r, c))),
    })),
    guard: [
      ...['out', watched.sheetId],
      cells.map((c) => [c.row, c.column, c.holds.startsWith('f:') ? 'f:' : c.holds]),
    ],
  };
}
const wordsOf = (cells: readonly KeptCell[]): string =>
  cells.length === 0 ? 'empty rows' : short(cells.map((c) => c.holds.slice(2)).join(' | '), 200);

/** The new rows as they were written, side by side and with nothing else in them, wherever they stand by now. */
function rowsOut(now: Book, pages: Pages, page: Page, w: Rows): Back | null {
  const count = w.wanted.reduce((a, b) => a + b, 0);
  const { within, formulas } = w;
  const cellsIn = (row: number): KeptCell[] =>
    cellsOf(page, [{ row, count: 1 }]).filter(
      ({ column: c }) => within === undefined || (c >= within.left && c <= within.right),
    );
  const isOurs = (row: number): boolean => {
    const cells = cellsIn(row);
    const [typed, own] = [true, false].map((is) => cells.filter((c) => c.holds.startsWith('f:') !== is));
    if (typed === undefined || own === undefined) return false;
    // A formula or a note that somebody has put there since would go with the row.
    if (within === undefined && hasMarks(page, row)) return false;
    const isCarried = ({ column, holds }: KeptCell): boolean =>
      formulas === undefined || formulas.some((f) => f.column === column && f.reads === fromRow(holds, row));
    if (!own.every(isCarried)) return false;
    return w.rows.some(
      (r) =>
        r.length === typed.length &&
        r.every((c, i) => typed[i]?.column === c.column && typed[i]?.holds === c.holds),
    );
  };
  const starts = [w.top, ...firstRows(page, w)].filter((row) =>
    Array.from({ length: count }, (_, i) => row + i).every(isOurs),
  );
  const [row] = starts;
  // Where the same rows stand twice, only their old place says which are ours.
  if (row === undefined || (row !== w.top && new Set(starts).size > 1)) return null;
  if (within === undefined) return takenOut(now, pages, page, [{ row, count }]);
  const cells = Array.from({ length: count }, (_, i) =>
    cellsIn(row + i).map((c) => ({ ...c, row: row + i })),
  ).flat();
  for (const c of cells) checkOpen(page, c.row, c.column);
  const before = printsOf(page, row, row + count - 1, within);
  return {
    steps: cells.map((c) => ({
      ...{ step: 'put', sheetId: w.sheetId, row: c.row, column: c.column, holds: '' },
    })),
    watched: {
      ...{ is: 'block', name: w.name, sheetId: w.sheetId, top: row, before, after: before.map(() => '') },
      ...{ within, back: { put: 'out', runs: [] } },
    },
    diff: cells.map((c) => ({
      ...{ sheet: page.name, ref: `${letterOf(c.column)}${c.row}`, after: '' },
      before: short(c.holds.slice(2), 200),
    })),
    guard: ['emptied', w.sheetId, cells.map((c) => [c.row - row, c.column, plainHolds(c.holds)])],
  };
}
const firstRows = (page: Page, { rows: [row] }: Rows): readonly number[] => {
  const [first] = row ?? [];
  return first === undefined ? [] : page.rowsWith(first.column, first.holds);
};

function blockBack(now: Book, pages: Pages, page: Page, w: Block, left: string[]): Back | null {
  const { back, sheetId } = w;
  const { runs } = back;
  if (back.put === 'out') {
    if (stateOf(new Map([[sheetId, page]]), w) !== 'after') return null;
    // Somebody may have written into the rows that were empty: their print would say so, and a formula has none.
    return cellsOf(page, runs).length > 0 || runs.some((r) => anyMarks(page, r))
      ? null
      : takenOut(now, pages, page, runs);
  }
  if (w.gone === undefined)
    throw needsApp('what these rows held was not kept. The history of versions at the service has it');
  // An undo before this one may have come only so far.
  const soFar = backSoFar(page, w);
  if (soFar === null) return null;
  const { isIn, missing } = soFar;
  const rest = runs.slice(isIn.length);
  const first = runs[0]?.row ?? 1;
  let more = 0;
  const inserts = rest.map(({ row, count }): Step => {
    const isLikeAbove = row > 1 && page.print(row - more) === '';
    more += count;
    return { step: 'insert', sheetId, row, count, isLikeAbove };
  });
  const sheets = now.entries.map((e) => e.name.toLowerCase());
  const longer: Step[] = [];
  const diff: OnlinePlan['diff'] = missing.map((c) => ({
    ...{ sheet: page.name, ref: `${letterOf(c.column)}${first + c.row}` },
    ...{ before: '', after: short(c.holds.slice(2), 200) },
  }));
  for (const { name, spot, before, after } of w.shorter ?? []) {
    const on = pages.get(spot.sheetId);
    const { row: at, holds } =
      on === undefined ? { row: null, holds: '' } : shorterNow(sheets, page, isIn, { on, spot, after });
    const is = on === undefined || at === null ? null : on.at(at, spot.column);
    if (is === before && isIn.length > 0) continue;
    if (on === undefined || at === null || is !== holds) {
      left.push(`${name}: its formula has changed since, so look whether it reads the rows again`);
      continue;
    }
    const row = on === page ? downBy(rest, at) : at;
    longer.push({ step: 'put', sheetId: spot.sheetId, row, column: spot.column, holds: before });
    diff.push({
      ...{ sheet: on.name, ref: `${letterOf(spot.column)}${row}` },
      ...{ before: short(holds.slice(2), 200), after: short(before.slice(2), 200) },
    });
  }
  return {
    steps: [...inserts, ...putsOf(missing, sheetId, first), ...longer],
    watched: {
      ...{ is: 'block', name: w.name, sheetId, top: w.top, after: w.before },
      before: printsOf(page, w.top, w.top + w.before.length - more - 1),
      back: { put: 'out', runs },
    },
    diff,
    guard: ['in', sheetId, missing.map((c) => [c.row, c.column, c.holds])],
  };
}
const anyMarks = (page: Page, { row, count }: Run): boolean =>
  Array.from({ length: count }, (_, i) => row + i).some((r) => hasMarks(page, r));
const putsOf = (cells: readonly KeptCell[], sheetId: number, top: number): Step[] =>
  cells.map(({ row, column, holds }) => ({ step: 'put', sheetId, row: top + row, column, holds }));

function sortedBack(page: Page, w: Sorted): Back | null {
  const { step, cells } = w;
  if (cells === undefined)
    throw needsApp('the old order was not kept. The history of versions at the service has it');
  if (stateOf(new Map([[step.sheetId, page]]), w) !== 'after') return null;
  const { top, bottom, left, right, sheetId } = step;
  // The old values go into cells, and a formula or a note that somebody has put there since belongs to its row.
  if (anyMarks(page, { row: top, count: bottom - top + 1 })) return null;
  const old = new Map(cells.map((c) => [`${c.row},${c.column}`, c.holds]));
  const steps: Step[] = [];
  const now: KeptCell[] = [];
  for (let row = top; row <= bottom; row++)
    for (let column = left; column <= right; column++) {
      const [is, was]: Holds[] = [page.at(row, column), old.get(`${row - top},${column}`) ?? ''];
      if (/^[fw]:/.test(is ?? '')) return null;
      if (is !== '') now.push({ row: row - top, column, holds: is ?? '' });
      if (is !== was) steps.push({ step: 'put', sheetId, row, column, holds: was ?? '' });
    }
  return {
    steps,
    watched: { ...w, before: inRange(page, step), cells: now, order: w.before },
    diff: [
      {
        sheet: page.name,
        ref: w.name.replace(/^.*!/, ''),
        before: '',
        after: 'in the order that it had before',
      },
    ],
    guard: ['order', sheetId, w.before],
  };
}
