import { type Holds, type Step, writtenBy } from '../../connections/files/steps.ts';
import { type CellChange, arrangedOf, rowsIn, valuesOf } from '../edits.ts';
import { failed } from '../limits.ts';
import { holdsOf } from './holds.ts';
import { handsOut } from './outward.ts';
import type { OnlinePlan, Watched } from './steps.ts';
import type { OnlineAsk } from './work.ts';

/** More than any sheet has at a service. */
const MOST = 20_000_000;
const isPlace = (n: unknown): boolean => Number.isSafeInteger(n) && Number(n) >= 1 && Number(n) <= MOST;
const isSheet = (n: unknown): boolean => Number.isSafeInteger(n) && Number(n) >= 0;
const other = (): Error => failed('the steps are others than those that were asked for');

/** What the steps of an edit may bring, each as often as it was asked for. */
interface Allowed {
  holds: Map<Holds, number>;
  /** Rows of its own that a formula of the sheet goes on in. */
  hasFormulas: boolean;
  /** Steps beside those that write a value. */
  others: ((s: Exclude<Step, { step: 'put' }>) => boolean)[];
  /** All of `others` have to come. */
  isWhole: boolean;
  mayEmpty: boolean;
  /** Rows go that only the planner knows. Then as many are told as go, beside so many other lines. */
  goes?: { besides: number };
}
const counted = (all: readonly Holds[]): Map<Holds, number> => {
  const out = new Map<Holds, number>();
  for (const h of all) out.set(h, (out.get(h) ?? 0) + 1);
  return out;
};

function ofChanges(changes: readonly CellChange[]): Allowed {
  const [structure] = changes.filter((c) => c.op === 'structure');
  const none = { holds: counted([]), hasFormulas: false, mayEmpty: false };
  if (structure !== undefined) {
    const { kind, at } = structure;
    const { count } = rowsIn(at);
    const wanted = kind === 'insert_rows' ? 'insert' : 'delete';
    return {
      ...{ ...none, isWhole: true },
      others: [(s) => s.step === wanted && s.count === count],
    };
  }
  const local = changes.filter((c) => c.op !== 'structure');
  const arranged = arrangedOf(local);
  if (arranged !== null) {
    const { remove, sort = [] } = arranged;
    const isOrder = (s: Step): boolean =>
      s.step === 'sort' &&
      s.by.length === sort.length &&
      s.by.every((b, i) => b.isDown === (sort[i]?.dir === 'desc'));
    const others = sort.length === 0 ? [] : [isOrder];
    return {
      ...{ ...none, isWhole: true, others },
      ...(remove === undefined || remove.length === 0 ? {} : { goes: { besides: others.length } }),
    };
  }
  const holds = counted(local.flatMap(valuesOf).map((v) => holdsOf(v, 'a cell')));
  const rows = local.find((c) => c.op === 'append')?.rows.length;
  return {
    ...{ holds, mayEmpty: false, isWhole: false, hasFormulas: rows !== undefined },
    others:
      rows === undefined
        ? []
        : [(s) => (s.step === 'add' ? s.rows.length === rows : s.step === 'insert' && s.count === rows)],
  };
}
function ofBack(watched: readonly Watched[]): Allowed {
  const holds: Holds[] = [];
  const others: Allowed['others'] = [];
  for (const w of watched)
    if (w.is === 'cell') holds.push(w.back?.holds ?? w.before);
    else if (w.is === 'sorted') holds.push(...(w.cells ?? []).map((c) => c.holds));
    else if (w.is === 'rows') {
      const count = w.wanted.reduce((a, b) => a + b, 0);
      others.push((s) => s.step === 'delete' && s.count === count);
    } else {
      const { put, runs } = w.back;
      holds.push(...(w.gone ?? []).map((c) => c.holds), ...(w.shorter ?? []).map((c) => c.before));
      for (const { count } of runs)
        others.push((s) => s.step === (put === 'in' ? 'insert' : 'delete') && s.count === count);
    }
  return { ...{ holds: counted(holds), others, mayEmpty: true }, ...{ hasFormulas: false, isWhole: false } };
}

function placesOf(s: Step): unknown[] {
  switch (s.step) {
    case 'put':
      return [s.row, s.column];
    case 'add':
      return [s.row, s.left];
    case 'sort':
      return [s.top, s.bottom, s.left, s.right, ...s.by.map((b) => b.column)];
    case 'insert':
    case 'delete':
      return [s.row, s.count];
  }
}

/**
 * The planner has read a file of somebody else, so nothing is believed of what it says: only values that were asked for go
 * out, and only as many rows are put in or taken out. Gives what of its formulas hands values to the outside.
 */
export function checkSteps(
  { steps, counts }: Pick<OnlinePlan, 'steps'> & Partial<Pick<OnlinePlan, 'counts'>>,
  ask: Exclude<OnlineAsk, { do: 'look' }>,
): string[] {
  if (!Array.isArray(steps) || steps.length === 0) throw other();
  const may = ask.do === 'plan' ? ofChanges(ask.changes) : ofBack(ask.watched);
  const sends = new Set<string>();
  let gone = 0;
  for (const s of steps) {
    if (!isSheet(s.sheetId)) throw other();
    if (!placesOf(s).every(isPlace)) throw other();
    if (s.step === 'delete' && may.goes !== undefined) gone += s.count;
    else if (s.step !== 'put') {
      const at = may.others.findIndex((is) => is(s));
      if (at < 0) throw other();
      may.others.splice(at, 1);
    }
    for (const holds of writtenBy([s])) {
      if (typeof holds !== 'string') throw other();
      if (holds.startsWith('f:')) for (const by of handsOut(holds.slice(3))) sends.add(by);
      // A cell of a new row that nothing was given for is empty.
      if (holds === '' && (may.mayEmpty || s.step === 'add')) continue;
      const left = may.holds.get(holds) ?? 0;
      if (left > 0) may.holds.set(holds, left - 1);
      else if (!(may.hasFormulas && holds.startsWith('f:='))) throw other();
    }
  }
  if (may.isWhole && may.others.length > 0) throw other();
  if (may.goes !== undefined && (gone === 0 || counts?.cells !== gone + may.goes.besides)) throw other();
  return [...sends];
}
