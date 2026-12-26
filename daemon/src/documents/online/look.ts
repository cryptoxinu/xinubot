import type { Json } from '@xinu/proto';
import { short } from '../answer.ts';
import { DocFault, needsApp } from '../limits.ts';
import { letterOf } from '../refs.ts';
import { MOST_LINES } from '../verify.ts';
import type { Book } from '../xlsx/workbook.ts';
import { countRows } from './append.ts';
import { cellsBack } from './cells.ts';
import { sendsOf } from './outward.ts';
import { type Holds, type Page, type Pages, pagesOf, rowOf } from './spots.ts';
import type { KeptCell, Looked, OnlinePlan, State, Step, Watched } from './steps.ts';
import { checkRows, inRows, printsOf } from './structure.ts';

type Rows = Extract<Watched, { is: 'rows' }>;
type Block = Extract<Watched, { is: 'block' }>;
type Sorted = Extract<Watched, { is: 'sorted' }>;

const isSame = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const inRange = (page: Page, { top, bottom, left, right }: Sorted['step']): string[] =>
  printsOf(page, top, bottom, { left, right });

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
    case 'block': {
      const now = (all: readonly string[]): string[] => printsOf(page, w.top, w.top + all.length - 1);
      if (isSame(now(w.after), w.after)) return 'after';
      return isSame(now(w.before), w.before) ? 'before' : 'other';
    }
    case 'sorted': {
      const now = inRange(page, w.step);
      if (isSame(now, w.before)) return 'before';
      return isSame(now.toSorted(), w.before.toSorted()) ? 'after' : 'other';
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
  const [steps, watched, diff, guard]: [Step[], Watched[], OnlinePlan['diff'], Json[]] = [
    ...([out.steps, out.watched, out.diff, out.guard] as const),
  ];
  for (const w of all) {
    if (w.is === 'cell') continue;
    const page = pages.get(w.is === 'sorted' ? w.step.sheetId : w.sheetId);
    const one =
      page === undefined
        ? null
        : w.is === 'rows'
          ? rowsOut(page, w)
          : w.is === 'block'
            ? blockBack(page, w)
            : sortedBack(page, w);
    if (one === null) {
      left.push(`${w.name}: somebody has changed these rows since, or moved them`);
      continue;
    }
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
    ...{ stale: [], sends: sendsOf(pages), asText: [], canUndo: true },
    notes: left.length === 0 ? [] : [`These stay as they are: ${left.slice(0, 20).join('; ')}`],
  };
}

interface Back {
  steps: Step[];
  watched: Watched;
  diff: OnlinePlan['diff'];
  guard: Json;
}
const AROUND = 20;
/** What a stretch of rows holds before and after some of them have gone. */
function without(page: Page, row: number, count: number): Pick<Block, 'top' | 'before' | 'after'> {
  const top = Math.max(1, row - 1);
  const before = printsOf(page, top, Math.max(row + count - 1, Math.min(page.bottom, row + count + AROUND)));
  return { top, before, after: [...before.slice(0, row - top), ...before.slice(row - top + count)] };
}
function goneOf(page: Page, row: number, count: number): KeptCell[] {
  const gone: KeptCell[] = [];
  const { used } = page.grid;
  if (used !== null)
    page.grid.each({ ...used, top: row, bottom: row + count - 1 }, (_, r, column) => {
      const holds = page.at(r, column);
      if (holds !== '' && !holds.startsWith('w:')) gone.push({ row: r - row, column, holds });
    });
  return gone;
}
function takenOut(page: Page, row: number, count: number, sheetId: number): Back {
  checkRows(page, row, row + count - 1);
  const gone = goneOf(page, row, count);
  return {
    steps: [{ step: 'delete', sheetId, row, count }],
    watched: {
      ...{ is: 'block', name: `${page.name}!${inRows(row, count)}`, sheetId, gone },
      ...{ ...without(page, row, count), back: { put: 'in', row, count } },
    },
    diff: [{ sheet: page.name, ref: inRows(row, count), before: wordsOf(gone), after: '(gone)' }],
    guard: ['out', sheetId, gone.map((c) => [c.row, c.column, c.holds.startsWith('f:') ? 'f:' : c.holds])],
  };
}
const wordsOf = (cells: readonly KeptCell[]): string =>
  cells.length === 0 ? 'empty rows' : short(cells.map((c) => c.holds.slice(2)).join(' | '), 200);

/** The new rows as they were written, side by side and with nothing else in them, wherever they stand by now. */
function rowsOut(page: Page, w: Rows): Back | null {
  const count = w.wanted.reduce((a, b) => a + b, 0);
  const isOurs = (row: number): boolean => {
    const typed = goneOf(page, row, 1).filter((c) => !c.holds.startsWith('f:'));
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
  return takenOut(page, row, count, w.sheetId);
}
const firstRows = (page: Page, { rows: [row] }: Rows): readonly number[] => {
  const [first] = row ?? [];
  return first === undefined ? [] : page.rowsWith(first.column, first.holds);
};

function blockBack(page: Page, w: Block): Back | null {
  const { back, sheetId } = w;
  if (stateOf(new Map([[sheetId, page]]), w) !== 'after') return null;
  const { row, count } = back;
  if (back.put === 'out')
    // Somebody may have written into the rows that were empty: their print would say so, and a formula has none.
    return goneOf(page, row, count).length > 0 ? null : takenOut(page, row, count, sheetId);
  if (w.gone === undefined)
    throw needsApp('what these rows held was not kept. The history of versions at the service has it');
  return {
    steps: [
      { step: 'insert', sheetId, row, count, isLikeAbove: row > 1 && page.print(row) === '' },
      ...putsOf(w.gone, sheetId, row),
    ],
    watched: { ...w, before: w.after, after: w.before, back: { put: 'out', row, count } },
    diff: w.gone.slice(0, MOST_LINES).map((c) => ({
      sheet: page.name,
      ref: `${letterOf(c.column)}${row + c.row}`,
      before: '',
      after: short(c.holds.slice(2), 200),
    })),
    guard: ['in', sheetId, w.gone.map((c) => [c.row, c.column, c.holds])],
  };
}
const putsOf = (cells: readonly KeptCell[], sheetId: number, top: number): Step[] =>
  cells.map(({ row, column, holds }) => ({ step: 'put', sheetId, row: top + row, column, holds }));

function sortedBack(page: Page, w: Sorted): Back | null {
  const { step, cells } = w;
  if (cells === undefined)
    throw needsApp('the old order was not kept. The history of versions at the service has it');
  if (stateOf(new Map([[step.sheetId, page]]), w) !== 'after') return null;
  const { top, bottom, left, right, sheetId } = step;
  const old = new Map(cells.map((c) => [`${c.row},${c.column}`, c.holds]));
  const steps: Step[] = [];
  const now: KeptCell[] = [];
  for (let row = top; row <= bottom; row++)
    for (let column = left; column <= right; column++) {
      const [is, was]: Holds[] = [page.at(row, column), old.get(`${row - top},${column}`) ?? ''];
      if (is !== '') now.push({ row: row - top, column, holds: is ?? '' });
      if (is !== was) steps.push({ step: 'put', sheetId, row, column, holds: was ?? '' });
    }
  return {
    steps,
    watched: { ...w, before: inRange(page, step), cells: now },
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
