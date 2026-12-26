import type { Block, Json, Operand, Part, Scalar, View, Worked } from '@xinu/proto';
import { type Outcome, failed, unitOf, workOut } from './derive.ts';
import { type Amount, amountOf, canonical, dayIn, holds, isTooLarge, tidy } from './numbers.ts';
import {
  type Row,
  type State,
  Lacks,
  blockRows,
  countedRows,
  isEmpty,
  isWorked,
  omit,
  textOf,
  unfiltered,
} from './rows.ts';

/**
 * What code works out of two values: `left`, `per` and `until` (R-405). Each side is a number, a date, a block that holds
 * one value, a cell, or a rule over rows. `Rules/Operands.swift` in XinuKit does the same.
 */

/** One side: its value, or nothing where the rows do not say. */
interface Side {
  value?: Scalar;
  unit: string;
  missing: number;
}
type Found = Side | { fault: 'no_such_value' | 'too_large' } | Extract<Outcome, { fault: unknown }>;
const NOTHING: Side = { unit: '', missing: 0 };
const NO_VALUE = { fault: 'no_such_value' } as const;

export const isOfTwo = (w: Worked): boolean => w.rule === 'left' || w.rule === 'per' || w.rule === 'until';

/** The block, the row and the field that "shops.r1.cost" names. A row is named by its id, else by its title. */
export function cellIn(
  view: View,
  name: string,
): { block: Block; rows: Row[]; row: Row; field: string } | undefined {
  const [first, last] = [name.indexOf('.'), name.lastIndexOf('.')];
  if (first < 0) return undefined;
  const block = view.blocks.find((b) => b.id === name.slice(0, first));
  if (block === undefined) return undefined;
  const rows = blockRows(view, unfiltered(block)) ?? [];
  const wanted = name.slice(first + 1, last);
  const only = first === last ? (rows.length === 1 ? rows[0] : undefined) : undefined;
  const row =
    only ?? rows.find((r) => textOf(r['id']) === wanted) ?? rows.find((r) => titleOf(block, r) === wanted);
  return row === undefined ? undefined : { block, rows, row, field: name.slice(last + 1) };
}
export const titleOf = (b: Block, row: Row): string =>
  textOf(row[b.type === 'table' ? (b.columns[0]?.key ?? 'title') : 'title']);

function sideOf(view: View, o: Operand | undefined, state: State): Found {
  if (o === undefined) return NO_VALUE;
  if (typeof o !== 'object' && isTooLarge(o)) return { fault: 'too_large' };
  if (typeof o === 'number') return { ...NOTHING, value: o };
  if (typeof o !== 'string') return ofRows(view, o, state);
  const block = view.blocks.find((b) => b.id === o);
  if (block !== undefined) return ofBlock(block, state);
  const cell = cellIn(view, o);
  if (cell !== undefined) {
    const v = cell.row[cell.field];
    if (!cell.rows.some((r) => cell.field in r)) return { fault: 'no_such_field' };
    if (isEmpty(v)) return { ...NOTHING, missing: 1 };
    if (isTooLarge(v)) return { fault: 'too_large' };
    const side = read(v, unitOf(cell.block, cell.field));
    return new Lacks(cell.block).of(cell.row).isPart(cell.field) ? { ...side, missing: 1 } : side;
  }
  return amountOf(o) === null && dayIn(o) === null ? NO_VALUE : read(o, '');
}

const read = (v: Json | undefined, unit: string): Side => {
  const amount = amountOf(v);
  if (amount === null) return { ...NOTHING, value: textOf(v) };
  return { ...NOTHING, value: amount.n, unit: amount.unit === '' ? unit : amount.unit };
};

function ofBlock(b: Block, state: State): Found {
  if (b.type === 'slider' || b.type === 'stepper') return read(state[b.id] ?? b.value, b.unit ?? '');
  if (b.type === 'picker') {
    const held = state[b.id] ?? b.value;
    return isEmpty(held) ? { ...NOTHING, missing: 1 } : read(held, '');
  }
  if (b.type !== 'stat') return NO_VALUE;
  if (!isWorked(b.value)) return read(b.value, b.unit ?? '');
  const { result, unit = b.unit ?? '', missing = 0 } = b.value;
  return result === undefined ? { ...NOTHING, missing } : { ...read(result, unit), missing };
}

/** What the number counts, where the rows name no unit. */
const NAMED: Partial<Record<string, string>> = { nights: 'nights', days: 'days', booked: 'min' };

function ofRows(view: View, p: Part, state: State): Found {
  if (isOfTwo(p)) return NO_VALUE;
  const block = view.blocks.find((b) => b.id === p.of.block);
  if (block === undefined) return { fault: 'no_such_rows' };
  // A total row is no row that a rule counts, here as in a figure of its own.
  const rows = countedRows(view, block, state);
  if (rows === null) return { fault: 'no_such_rows' };
  const got = workOut(p, rows, state, block);
  if (failed(got)) return got;
  const { result, missing = 0, unit = NAMED[p.rule] ?? '' } = got;
  return result === undefined ? { ...NOTHING, missing } : { ...read(result, unit), missing };
}

/** The blocks that a value of two sides stands on. */
export function standsOn(w: Worked): string[] {
  return [w.a, w.b].flatMap((o) => {
    if (typeof o === 'string') return [o.includes('.') ? o.slice(0, o.indexOf('.')) : o];
    return typeof o === 'object' && o.of.block !== undefined ? [o.of.block] : [];
  });
}

type Two = { side: 'a' | 'b'; fault: Extract<Outcome, { fault: unknown }>['fault'] };

export function ofTwo(view: View, w: Worked, state: State, today: string | undefined): Worked | Two {
  const a = sideOf(view, w.a, state);
  if ('fault' in a) return { side: 'a', fault: a.fault };
  const asked = omit(w, 'result', 'total', 'missing');
  if (w.rule === 'until') {
    const [now, day] = [dayIn(today), dayIn(a.value)];
    if (a.value === undefined) return { ...asked, ...lacking(a.missing) };
    if (day === null) return { side: 'a', fault: 'no_dates' };
    // Without a clock what was worked out last still stands.
    if (now === null) return w;
    return { ...asked, result: (day.day ?? 0) - (now.day ?? 0) };
  }
  const b = sideOf(view, w.b, state);
  if ('fault' in b) return { side: 'b', fault: b.fault };
  const missing = lacking(a.missing + b.missing);
  if (a.value === undefined || b.value === undefined) return { ...asked, ...missing };
  if (typeof a.value !== 'number') return { side: 'a', fault: 'no_numbers' };
  if (typeof b.value !== 'number') return { side: 'b', fault: 'no_numbers' };
  const [x, y] = [
    { n: a.value, unit: a.unit },
    { n: b.value, unit: b.unit },
  ];
  if (w.rule === 'per') {
    if (y.n === 0) return { ...asked, ...missing };
    if (!holds(x.n / y.n)) return { side: 'b', fault: 'too_large' };
    return { ...asked, result: tidy(x.n / y.n), ...missing, ...inUnit(w.unit ?? perUnit(x, y)) };
  }
  if (x.unit !== '' && y.unit !== '' && canonical(x.unit) !== canonical(y.unit))
    return { side: 'b', fault: 'mixed_units' };
  if (!holds(x.n - y.n)) return { side: 'b', fault: 'too_large' };
  return { ...asked, result: tidy(x.n - y.n), ...missing, ...inUnit(w.unit ?? (x.unit || y.unit)) };
}
const lacking = (missing: number): { missing?: number } => (missing === 0 ? {} : { missing });
const inUnit = (unit: string): { unit?: string } => (unit === '' ? {} : { unit });

const EACH = /^(\S+?)\s?(?:\/|\s(?:an?|per|each)\s)\s?(\S+)$/;

/** "EUR per night"; and money over money a month is months. */
export function perUnit(a: Amount, b: Amount): string {
  const [x, y] = [canonical(a.unit), canonical(b.unit)];
  const [, what = '', time = ''] = EACH.exec(y) ?? [];
  if (time !== '' && canonical(what) === x) return time.endsWith('s') ? time : `${time}s`;
  if (y === '') return x;
  if (x === y) return '';
  return `${x} per ${one(y)}`.trim();
}
/** "nights" is "night". */
const one = (unit: string): string =>
  unit === 'people' ? 'person' : /[^s]s$/.test(unit) && unit.length > 2 ? unit.slice(0, -1) : unit;
