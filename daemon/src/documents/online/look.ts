import type { Json } from '@xinu/proto';
import { short } from '../answer.ts';
import { DocFault, needsApp } from '../limits.ts';
import { letterOf } from '../refs.ts';
import { MOST_LINES } from '../verify.ts';
import type { Book } from '../xlsx/workbook.ts';
import { countRows, plainHolds } from './append.ts';
import { cellsBack } from './cells.ts';
import { isExcel } from './excel.ts';
import { type Tried, backSoFar, downBy, shorterNow } from './half.ts';
import { hasMarks } from './lost.ts';
import { isInOrder } from './order.ts';
import { sendsOf } from './outward.ts';
import { type Holds, type Page, type Pages, fromRow, nameOf, pagesOf, rowOf } from './spots.ts';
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
import { cellsOf, checkRows, deletesOf, formsOf, inRows, lastOf, printsOf, taken } from './structure.ts';

type Rows = Extract<Watched, { is: 'rows' }>;
type Block = Extract<Watched, { is: 'block' }>;
type Sorted = Extract<Watched, { is: 'sorted' }>;

const isSame = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const inRange = (page: Page, { top, bottom, left, right }: Sorted['step']): string[] =>
  printsOf(page, top, bottom, { left, right });

const rowsIn = ({ top, bottom }: Sorted['step']): number[] =>
  Array.from({ length: bottom - top + 1 }, (_, i) => top + i);

/**
 * What is known of an edit before anybody looks. `isDone`: the service has said that it carried it out. `isSure`: what is
 * read now shows it, too.
 */
export interface Known {
  isDone: boolean;
  isSure: boolean;
}
const CARRIED_OUT: Known = { isDone: true, isSure: true };
const NOT_HEARD: Known = { isDone: false, isSure: false };

/**
 * Where the last rows of a sheet go, those that are to stay are there before it as well, so what was below them counts
 * too. Rows that look the same before and after prove nothing: only the word of the service says what became of them.
 */
function blockState(page: Page, w: Block, { isDone, isSure }: Known): State {
  const { before, after, forms, within, top } = w;
  const isAt = (all: readonly string[], now: typeof formsOf): boolean => {
    const count = w.isLast === true ? Math.max(before.length, after.length) : all.length;
    const to = top + count - 1;
    return isSame(now(page, top, to), [...all, ...Array<string>(count - all.length).fill('')]);
  };
  const prints = (all: readonly string[]): boolean => isAt(all, (p, a, b) => printsOf(p, a, b, within));
  const [isOld, isNew] = [prints(before), prints(after)];
  if (isOld && isNew) {
    const [old, own] =
      forms === undefined ? [true, true] : [isAt(forms.before, formsOf), isAt(forms.after, formsOf)];
    if (old !== own) return own ? 'after' : 'before';
    return isDone ? 'after' : 'other';
  }
  if (isNew) return 'after';
  // An empty row that came in among empty ones and rows with nothing but formulas has moved those.
  if (isOld) return forms === undefined || isAt(forms.before, formsOf) ? 'before' : 'other';
  // Somebody may have written below the last row right after it.
  const isThere = isSure && isSame(printsOf(page, top, top + after.length - 1, within), after);
  return isThere ? 'after' : 'other';
}

/** `either`: beside a row that looks the same, a formula reads as if it had moved already. */
function stateOf(pages: Pages, w: Watched, known: Known): State | 'either' {
  const page = pages.get(w.is === 'cell' ? w.spot.sheetId : w.is === 'sorted' ? w.step.sheetId : w.sheetId);
  if (page === undefined) return 'gone';
  switch (w.is) {
    case 'cell': {
      const { spot, was } = w;
      const row = rowOf(page, spot);
      const is = row === null ? null : page.at(row, spot.column);
      // As long as the rows above it have not come or gone, a total still stands where it did.
      const isOld =
        was !== undefined &&
        rowOf(page, { ...spot, row: was }) === was &&
        page.at(was, spot.column) === w.before;
      if (is === w.after) return isOld ? 'either' : 'after';
      if (isOld) return 'before';
      if (row === null) return 'gone';
      // An old formula at the destination alone does not show that the original row stayed put.
      if (was !== undefined) return 'other';
      // Its row has moved, and what was written may have come to where that stood before.
      const isBeside = row !== spot.row && page.at(spot.row, spot.column) === w.after;
      return is === w.before && !isBeside ? 'before' : 'other';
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
    case 'block':
      return blockState(page, w, known);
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
export async function lookAt(
  now: Book,
  all: readonly Watched[],
  known: Known = NOT_HEARD,
): Promise<Looked[]> {
  const pages = await pagesOf(now);
  const states = all.map((w) => stateOf(pages, w, known));
  // A structural change occupies a plan of its own. Only its rows can settle a tie between two balances.
  const at = all.findIndex((w) => w.is === 'rows' || w.is === 'block');
  const rows = all[at];
  const evidence = states[at];
  return all.map((w, i): Looked => {
    const state = states[i] ?? 'other';
    if (state !== 'either') return { name: w.name, state };
    const sameSheet =
      w.is === 'cell' && (rows?.is === 'rows' || rows?.is === 'block') && rows.sheetId === w.spot.sheetId;
    return {
      name: w.name,
      state: sameSheet && (evidence === 'before' || evidence === 'after') ? evidence : 'other',
    };
  });
}

/** What an edit wrote goes back to what stood there before, wherever nobody has changed it since (rule 32). */
export async function planBack(now: Book, all: readonly Watched[], tried?: Tried): Promise<OnlinePlan> {
  const pages = await pagesOf(now);
  const cells = all.flatMap((w) => (w.is === 'cell' && w.follows !== true ? [w] : []));
  // Whoever wants the edit again after its undo could not have such a formula: it would have to be written after the rows.
  const restoresFormula = cells.some((c) => c.back !== undefined);
  // A matching balance can settle a lost append in part, even when its rows never came.
  const added = all.find((w) => w.is === 'rows');
  const needsProof = tried !== undefined || restoresFormula;
  if (added !== undefined && needsProof && stateOf(pages, added, NOT_HEARD) !== 'after')
    throw new DocFault('conflict', 'cannot tell which rows were added, so nothing was taken back');
  // An append is a plan of its own. Only restore its formulas if the same plan can take the rows out.
  const on = added === undefined ? undefined : pages.get(added.sheetId);
  const removal = added === undefined || on === undefined ? null : rowsOut(now, pages, on, added);
  const { left, ...out } = await cellsBack(now, pages, added !== undefined && removal === null ? [] : cells);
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
          ? removal
          : w.is === 'block'
            ? blockBack({ now, pages, page, left, tried }, w)
            : sortedBack(page, w);
    if (one === 'unclear') {
      left.push(
        `${w.name}: an undo before this one got no clear answer, and nobody can say here how much of these rows is back already`,
      );
      continue;
    }
    if (one === null) {
      left.push(`${w.name}: somebody has changed these rows since, or moved them`);
      continue;
    }
    if (one.steps.length === 0) continue;
    steps.push(...one.steps);
    watched.push(one.watched, ...(one.beside ?? []));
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
    ...{ stale: [], sends: sendsOf(pages), asText: [], canUndo: !restoresFormula && watched.every(hasBack) },
    notes: left.length === 0 ? [] : [`These stay as they are: ${left.slice(0, 20).join('; ')}`],
  };
}

const hasBack = (w: Watched): boolean =>
  w.is !== 'block' || (w.within === undefined && (w.back.put === 'out' || w.gone !== undefined));

interface Back {
  steps: Step[];
  watched: Watched;
  /** What is written elsewhere because of these rows. */
  beside?: Watched[];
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
  // An empty list says no formulas were carried. Without a list we cannot tell.
  if (formulas === undefined) return null;
  const cellsIn = (row: number): KeptCell[] =>
    cellsOf(page, [{ row, count: 1 }]).filter(
      ({ column: c }) => within === undefined || (c >= within.left && c <= within.right),
    );
  const kindOf = (row: number): number => {
    const typed = cellsIn(row).filter((c) => !c.holds.startsWith('f:'));
    return w.rows.findIndex(
      (r) =>
        r.length === typed.length &&
        r.every((c, i) => typed[i]?.column === c.column && typed[i]?.holds === c.holds),
    );
  };
  const starts = [w.top, ...firstRows(page, w)].filter((top) => {
    // Each block must account for every requested copy on its own.
    const left = [...w.wanted];
    for (let row = top; row < top + count; row++) {
      const kind = kindOf(row);
      const remaining = left[kind] ?? 0;
      if (remaining === 0) return false;
      left[kind] = remaining - 1;
    }
    return true;
  });
  const [row] = starts;
  // Where the same rows stand twice, only their old place says which are ours.
  if (row === undefined || (row !== w.top && new Set(starts).size > 1)) return null;
  // A missing formula or a note can rule out deletion. Neither can identify a different block as ours.
  for (let at = row; at < row + count; at++) {
    if (within === undefined && hasMarks(page, at)) return null;
    const own = cellsIn(at).filter((c) => c.holds.startsWith('f:'));
    const isCarried = ({ column, holds }: KeptCell): boolean =>
      formulas.some((f) => f.column === column && f.reads === fromRow(holds, at));
    if (own.length !== formulas.length || !own.every(isCarried)) return null;
  }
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

function blockBack(
  o: { now: Book; pages: Pages; page: Page; left: string[]; tried: Tried | undefined },
  w: Block,
): Back | 'unclear' | null {
  const { now, pages, page, left } = o;
  const { back, sheetId } = w;
  const { runs } = back;
  if (back.put === 'out') {
    const known = o.tried === undefined ? CARRIED_OUT : NOT_HEARD;
    if (blockState(page, w, known) !== 'after') {
      if (o.tried !== undefined)
        throw new DocFault('conflict', 'cannot tell whether these rows were inserted, so they stay');
      return null;
    }
    // Somebody may have written into them: the print of a row that was empty would say so, and a formula has none.
    const own = new Map((w.gone ?? []).map((c) => [`${c.row},${c.column}`, c.holds]));
    const held = cellsOf(page, runs);
    const isOwn = held.length === own.size && held.every((c) => own.get(`${c.row},${c.column}`) === c.holds);
    return isOwn && !runs.some((r) => anyMarks(page, r)) ? takenOut(now, pages, page, runs) : null;
  }
  if (w.gone === undefined)
    throw needsApp('what these rows held was not kept. The history of versions at the service has it');
  // An undo before this one may have come only so far.
  const soFar = backSoFar(page, w, o.tried && { is: o.tried, inParts: isExcel(now) });
  if (soFar === null || soFar === 'unclear') return soFar;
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
  const beside: Watched[] = [];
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
    // A service that takes it in parts would put the rows in and say no to this, and the sum would be a wrong one.
    checkOpen(on, at, spot.column);
    const row = on === page ? downBy(rest, at) : at;
    beside.push({
      ...{ is: 'cell', name: nameOf(on, row, spot.column), spot: { ...spot, row } },
      ...{ before: holds, after: before, follows: true, ...(row === at ? {} : { was: at }) },
    });
    longer.push({ step: 'put', sheetId: spot.sheetId, row, column: spot.column, holds: before });
    diff.push({
      ...{ sheet: on.name, ref: `${letterOf(spot.column)}${row}` },
      ...{ before: short(holds.slice(2), 200), after: short(before.slice(2), 200) },
    });
  }
  const to = w.top + w.before.length - more - 1;
  const before = printsOf(page, w.top, to);
  return {
    steps: [...inserts, ...putsOf(missing, sheetId, first), ...longer],
    watched: {
      ...{ is: 'block', name: w.name, sheetId, top: w.top, before, after: w.before },
      ...{ back: { put: 'out', runs }, gone: w.gone, ...lastOf(page, w.top, before) },
      ...(w.forms === undefined
        ? {}
        : { forms: { before: formsOf(page, w.top, to), after: w.forms.before } }),
    },
    beside,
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
  if (stateOf(new Map([[step.sheetId, page]]), w, CARRIED_OUT) !== 'after') return null;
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
