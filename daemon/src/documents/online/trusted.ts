import { type Holds, type InBook, type Step, writtenBy } from '../../connections/files/steps.ts';
import { type CellChange, arrangedOf, cellsIn, rowsIn, rowsOf, setsOf } from '../edits.ts';
import { failed } from '../limits.ts';
import { parseRef } from '../refs.ts';
import type { TableRef } from '../types.ts';
import { holdsOf, idOf } from './holds.ts';
import { handsOut } from './outward.ts';
import { type Mover, rowBefore } from './rows.ts';
import type { Columns, OnlinePlan, Watched } from './steps.ts';
import type { OnlineAsk } from './work.ts';

/** More than any sheet has at a service. */
const MOST = 20_000_000;
const isPlace = (n: unknown): boolean => Number.isSafeInteger(n) && Number(n) >= 1 && Number(n) <= MOST;
const isSheet = (n: unknown): boolean => Number.isSafeInteger(n) && Number(n) >= 0;
const other = (): Error => failed('the steps are others than those that were asked for');

type Put = Extract<Step, { step: 'put' }>;
type Is<S> = (s: S) => boolean;
/** What the steps of an edit may bring, each as often as it was asked for. */
interface Allowed {
  /** By the value: the places where it may come to stand. */
  puts: Map<Holds, Is<Pick<Put, 'sheetId' | 'row' | 'column'>>[]>;
  /** Where a formula may come to stand that nobody has asked for by its text. */
  mayRead: Is<Put>;
  /** Steps beside those that write a value. */
  others: Is<Exclude<Step, Put>>[];
  /** All of `others` have to come. */
  isWhole: boolean;
  /** Cells that may be emptied, as often as it takes. */
  mayEmpty: Is<Put>;
  /** Rows go that only the planner knows. Then as many are told as go, beside so many other lines. */
  goes?: { besides: number; on: Is<{ sheetId: number }> };
}
const NOTHING = (): Allowed => ({
  ...{ puts: new Map(), mayRead: () => false, others: [], isWhole: false, mayEmpty: () => false },
});
function allow(a: Allowed, holds: Holds, is: Is<Pick<Put, 'sheetId' | 'row' | 'column'>>): void {
  const all = a.puts.get(holds);
  if (all === undefined) a.puts.set(holds, [is]);
  else all.push(is);
}

/** `isSame`: nobody has changed the file since it was read, so every row still has its number. */
export interface Asked {
  isSame: boolean;
  /** Its sheets have no numbers of their own, so each has the one of its name. */
  isExcel: boolean;
}
/** Texts, names of sheets, and the numbers of rows in what a formula reads. */
const ROWS =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{N}_.$])(?:(\$?[A-Z]{1,3}\$?)\d{1,7}|\$?\d{1,7}:\$?\d{1,7})(?![\p{L}\p{N}_(.!])/giu;
const withoutRows = (formula: string): string =>
  formula.replaceAll(ROWS, (all, column?: string) =>
    /^["']/.test(all) ? all : column === undefined ? '#:#' : `${column}#`,
  );
/**
 * A formula that is there and reads more rows now. What stood there is what the service is asked about right before the
 * change goes out, so the planner cannot make it up.
 */
function isLonger(put: Put, steps: readonly Step[], rows: InBook['rows']): boolean {
  const before = steps
    .slice(0, steps.indexOf(put))
    .filter((s): s is Mover => s.step === 'insert' || s.step === 'delete');
  const from = rowBefore(before, put.sheetId, put.row);
  const row = rows.find((r) => r.sheetId === put.sheetId && r.row === from);
  const held = row?.holds[put.column - row.left] ?? '';
  return held.startsWith('f:=') && withoutRows(held) === withoutRows(put.holds);
}

type OnSheet = (name: string) => Is<{ sheetId: number }>;
function ofChanges(
  changes: readonly CellChange[],
  on: OnSheet,
  { isSame }: Asked,
  { steps, rows }: { steps: readonly Step[]; rows: InBook['rows'] },
): Allowed {
  const out = NOTHING();
  const [structure] = changes.filter((c) => c.op === 'structure');
  if (structure !== undefined) {
    const { kind, at, sheet } = structure;
    const [{ from, count }, isOn] = [rowsIn(at), on(sheet)];
    const wanted = kind === 'insert_rows' ? 'insert' : 'delete';
    out.others = [(s) => s.step === wanted && s.count === count && isOn(s) && (!isSame || s.row === from)];
    return { ...out, isWhole: true };
  }
  const local = changes.filter((c) => c.op !== 'structure');
  // A table that is named by its id is on the sheet that the planner has found it on.
  const isOf = (table: TableRef): Is<{ sheetId: number }> =>
    typeof table === 'string' ? (s) => s.sheetId === steps[0]?.sheetId : on(table.sheet);
  const arranged = arrangedOf(local);
  if (arranged !== null) {
    const { remove, sort = [], table } = arranged;
    const isOn = isOf(table);
    const isOrder: Is<Step> = (s) =>
      s.step === 'sort' &&
      isOn(s) &&
      s.top <= s.bottom &&
      s.by.length === sort.length &&
      s.by.every(
        (b, i) => b.isDown === (sort[i]?.dir === 'desc') && b.column >= s.left && b.column <= s.right,
      );
    out.others = sort.length === 0 ? [] : [isOrder];
    const besides = out.others.length;
    return {
      ...{ ...out, isWhole: true },
      ...(remove === undefined || remove.length === 0 ? {} : { goes: { besides, on: isOn } }),
    };
  }
  for (const { sheet, ref, value } of cellsIn(setsOf(local))) {
    const [at, isOn] = [parseRef(ref), on(sheet)];
    allow(
      ...([out, holdsOf(value, 'a cell')] as const),
      (s) => isOn(s) && s.column === at?.column && (!isSame || s.row === at.row),
    );
  }
  const appended = rowsOf(local);
  if (appended === null) return out;
  const [count, isOn] = [appended.rows.length, isOf(appended.table)];
  // The new rows: those that are put in, or the empty ones that begin with the first value.
  const typed = steps.flatMap((s) => (s.step === 'put' && !s.holds.startsWith('f:') ? [s.row] : []));
  const top =
    steps.find((s) => s.step === 'insert' || s.step === 'add')?.row ??
    typed.reduce((a, b) => Math.min(a, b), MOST);
  const isNew: Is<Pick<Put, 'sheetId' | 'row'>> = (s) => isOn(s) && s.row >= top && s.row < top + count;
  for (const row of appended.rows)
    for (const value of Object.values(row)) allow(out, holdsOf(value, 'a cell'), isNew);
  out.others = [
    (s) => isOn(s) && (s.step === 'add' ? s.rows.length === count : s.step === 'insert' && s.count === count),
  ];
  // The formulas of the row above go on, and those that read all of the data read the new rows, too.
  return { ...out, mayRead: (s) => isNew(s) || isLonger(s, steps, rows) };
}

function ofBack(watched: readonly Watched[]): Allowed {
  const out = NOTHING();
  const empty: { sheetId: number; of: Columns }[] = [];
  const put = (sheetId: number, column: number, holds: Holds): void => {
    if (holds === '') empty.push({ sheetId, of: { left: column, right: column } });
    else allow(out, holds, (s) => s.sheetId === sheetId && s.column === column);
  };
  for (const w of watched)
    if (w.is === 'cell') put(w.spot.sheetId, w.spot.column, w.back?.holds ?? w.before);
    else if (w.is === 'gone') continue;
    else if (w.is === 'sorted') {
      const { sheetId, left, right } = w.step;
      for (const c of w.cells ?? []) put(sheetId, c.column, c.holds);
      empty.push({ sheetId, of: { left, right } });
    } else if (w.is === 'rows') {
      const { sheetId, within } = w;
      const count = w.wanted.reduce((a, b) => a + b, 0);
      if (within === undefined)
        out.others.push((s) => s.step === 'delete' && s.sheetId === sheetId && s.count === count);
      else empty.push({ sheetId, of: within });
    } else {
      const { sheetId } = w;
      const { put: way, runs } = w.back;
      if (way === 'in') for (const c of w.gone ?? []) put(sheetId, c.column, c.holds);
      for (const { spot, before } of w.shorter ?? []) put(spot.sheetId, spot.column, before);
      for (const { count } of runs)
        out.others.push(
          (s) =>
            s.step === (way === 'in' ? 'insert' : 'delete') && s.sheetId === sheetId && s.count === count,
        );
    }
  const mayEmpty: Is<Put> = (s) =>
    empty.some((e) => e.sheetId === s.sheetId && s.column >= e.of.left && s.column <= e.of.right);
  return { ...out, mayEmpty };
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

/** Takes one allowance for this value at this place. */
function spend(may: Allowed, holds: Holds, s: Extract<Step, { step: 'put' | 'add' }>): boolean {
  const all = may.puts.get(holds) ?? [];
  const at = all.findIndex((is) => (s.step === 'put' ? is(s) : is({ ...s, column: s.left })));
  if (at >= 0) all.splice(at, 1);
  return at >= 0;
}

/**
 * The planner has read a file of somebody else, so nothing is believed of what it says: only values that were asked for go
 * out, only to the sheet and the column that they were asked for, and only as many rows are put in or taken out. Gives
 * what of its formulas hands values to the outside.
 */
export function checkSteps(
  { steps, counts, book }: Pick<OnlinePlan, 'steps' | 'book'> & Partial<Pick<OnlinePlan, 'counts'>>,
  ask: Exclude<OnlineAsk, { do: 'look' }>,
  asked: Asked,
): string[] {
  if (!Array.isArray(steps) || steps.length === 0) throw other();
  // The service says no to a sheet that has another name than this.
  const names = new Map((book?.sheets ?? []).map((s) => [s.id, s.name.toLowerCase()]));
  if (asked.isExcel && [...names].some(([id, name]) => idOf(name) !== id)) throw other();
  const on: OnSheet = (name) => (s) => names.get(s.sheetId) === name.toLowerCase();
  const may =
    ask.do === 'plan'
      ? ofChanges(ask.changes, on, asked, { steps, rows: book?.rows ?? [] })
      : ofBack(ask.watched);
  const sends = new Set<string>();
  let gone = 0;
  for (const s of steps) {
    if (!isSheet(s.sheetId) || !names.has(s.sheetId)) throw other();
    if (!placesOf(s).every(isPlace)) throw other();
    if (s.step === 'delete' && may.goes?.on(s) === true) gone += s.count;
    else if (s.step !== 'put') {
      const at = may.others.findIndex((is) => is(s));
      if (at < 0) throw other();
      may.others.splice(at, 1);
    }
    if (s.step !== 'put' && s.step !== 'add') continue;
    for (const holds of writtenBy([s])) {
      if (typeof holds !== 'string') throw other();
      if (holds.startsWith('f:')) for (const by of handsOut(holds.slice(3))) sends.add(by);
      // A cell of a new row that nothing was given for is empty.
      if (holds === '' && (s.step === 'add' || may.mayEmpty(s))) continue;
      if (spend(may, holds, s)) continue;
      if (
        !holds.startsWith('f:=') ||
        !may.mayRead(s.step === 'put' ? s : { ...s, step: 'put', column: s.left, holds })
      )
        throw other();
    }
  }
  if (may.isWhole && may.others.length > 0) throw other();
  if (may.goes !== undefined && (gone === 0 || counts?.cells !== gone + may.goes.besides)) throw other();
  return [...sends];
}
