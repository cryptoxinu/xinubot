import type {
  Block,
  CalendarBlock,
  Filter,
  Json,
  JsonObject,
  RowsRef,
  Scalar,
  Value,
  View,
  Worked,
} from '@xinu/proto';
import { amountOf, instant, momentOf } from './numbers.ts';

/** A row as rules, sorting and filters see it: its own fields and its cells side by side. */
export type Row = JsonObject;
/** What stands in the controls of a view, by the id of the control. */
export type State = JsonObject;

export const isWorked = (v: unknown): v is Worked =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && ('rule' in v || 'from' in v);

/** A value as it stands: what the bot gave, or what code has worked out. */
export function plainOf(v: Value | undefined): Scalar | undefined {
  return isWorked(v) ? v.result : v;
}

export const flat = (row: object): Row => {
  const { cells = {}, ...own } = row as Row & { cells?: JsonObject };
  const fields = Object.entries(own).map(([k, v]) => [k, isWorked(v) ? (v.result ?? null) : v] as const);
  return { ...Object.fromEntries(fields.filter(([, v]) => v !== null && typeof v !== 'object')), ...cells };
};

/** The rows of a block, or null for a block that has none. */
export function rowsOf(view: View, id: string): Row[] | null {
  const block = view.blocks.find((b) => b.id === id);
  return block === undefined ? null : blockRows(view, block);
}

/** The rows that rules read: those of the block without the totals among them (R-405). */
export function countedRows(view: View, block: Block, state: State = stateOf(view)): Row[] | null {
  if (block.type !== 'list' && block.type !== 'table') return blockRows(view, block, state);
  const rows = block.rows.filter((r) => r.isTotal !== true).map(flat);
  return keptRows(rows, block.where, state, block);
}

/** Every row of a block as it is drawn. */
export function blockRows(view: View, block: Block, state: State = stateOf(view)): Row[] | null {
  switch (block.type) {
    case 'list':
    case 'table':
      return keptRows(block.rows.map(flat), block.where, state, block);
    case 'timeline':
      return block.events.map(flat);
    case 'calendar':
      return calendarRows(view, block, state);
    case 'chart':
      return (block.x ?? []).map((x, i) => ({
        x,
        ...Object.fromEntries(block.series.map((s) => [s.name, s.values?.[i] ?? null])),
      }));
    case 'board':
      return block.lanes.flatMap((lane) => lane.tokens.map((t) => ({ ...flat(t), lane: lane.title })));
    case 'tree':
      return block.nodes.map((node) => flat(node));
    case 'map':
      return block.stops.map(flat);
    case 'media':
      return block.pictures.map(flat);
    case 'choice':
    case 'picker':
      return (block.options ?? []).map(flat);
    case 'text':
    case 'stat':
    case 'drawing':
    case 'slider':
    case 'stepper':
    case 'field':
    case 'button':
    case 'timer':
    case 'section':
    case 'columns':
    case 'tabs':
    case 'strip':
    case 'left_out':
      return null;
  }
}

/** A calendar has the days it shows: of a day that day, of a week or a month what lies between its ends. */
function calendarRows(view: View, block: CalendarBlock, state: State): Row[] {
  const from = view.blocks.find((b) => b.id === block.rows && b !== block);
  const all =
    from === undefined
      ? (block.events ?? block.values ?? []).map(flat)
      : from.type === 'calendar'
        ? (from.events ?? []).map(flat)
        : (countedRows(view, from, state) ?? []).map(judged(from));
  const [first, last] = block.kind === 'day' ? [block.day, block.day] : [block.from, block.to];
  const [low, high] = [momentOf(first)?.day, momentOf(last)?.day];
  return all.filter((r) => {
    const day = dayOf(r);
    return day === null || ((low ?? day) <= day && day <= (high ?? day));
  });
}

/** The day a row stands on, counted from 1970. */
export const dayOf = (r: Row): number | null =>
  (momentOf(r['at']) ?? momentOf(r['day']) ?? momentOf(r['date']))?.day ?? null;

/** What each control holds before a finger has touched it. */
export function stateOf(view: View): State {
  const held = view.blocks.flatMap((b): [string, Json][] => {
    if (b.type === 'slider' || b.type === 'stepper') return [[b.id, b.value]];
    if (b.type === 'choice') return b.kind === 'quiz' ? [] : [[b.id, b.value ?? []]];
    if (b.type === 'picker' || b.type === 'field') return b.value === undefined ? [] : [[b.id, b.value]];
    return [];
  });
  return Object.fromEntries(held);
}

export const textOf = (v: Json | undefined): string =>
  typeof v === 'string' ? v : v === undefined || v === null || typeof v === 'object' ? '' : String(v);

export const isEmpty = (v: Json | undefined): boolean => v === undefined || v === null || v === '';

/** -1, 0 or 1 where the two can be put in an order, else null. */
export function compare(a: Json | undefined, b: Json | undefined): number | null {
  if (isEmpty(a) || isEmpty(b)) return null;
  const [x, y] = [amountOf(a), amountOf(b)];
  if (x !== null && y !== null) return Math.sign(x.n - y.n);
  const [s, t] = [momentOf(a), momentOf(b)];
  if (s !== null && t !== null && (s.day === null) === (t.day === null)) {
    return Math.sign(instant(s) - instant(t));
  }
  return null;
}

export function same(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (typeof a === 'string' && typeof b === 'string') return fold(a) === fold(b);
  return compare(a, b) === 0 && typeof a !== 'boolean' && typeof b !== 'boolean';
}

export const fold = (text: string): string => text.normalize('NFC').toLowerCase();

export function matches(row: Row, f: Filter, state: State): boolean {
  // A choice is held as the list of what is chosen, also where only one can be.
  const held = row[f.field];
  const all = Array.isArray(held) ? held : [held];
  const v = all.length > 1 ? held : all[0];
  const has = (x: Json): boolean => all.some((one) => same(one, x));
  if (f.set !== undefined && f.set !== (!isEmpty(v) && v !== false)) return false;
  if (f.is !== undefined && !(has(f.is) || (f.is === false && isEmpty(v)))) return false;
  if (f.not !== undefined && has(f.not)) return false;
  if (f.oneOf !== undefined && !f.oneOf.some(has)) return false;
  if (f.atLeast !== undefined && (compare(v, f.atLeast) ?? -1) < 0) return false;
  if (f.atMost !== undefined && (compare(v, f.atMost) ?? 1) > 0) return false;
  if (f.control === undefined) return true;
  const chosen = state[f.control];
  const wanted = Array.isArray(chosen) ? chosen : isEmpty(chosen) ? [] : [chosen ?? null];
  return wanted.length === 0 || wanted.some((x) => same(v, x));
}

export function keptRows(rows: Row[], where: Filter | undefined, state: State, block?: Block): Row[] {
  if (where === undefined) return rows;
  const judge = judged(block);
  return rows.filter((r) => matches(judge(r), where, state));
}

/**
 * The columns that a sum inside a row does not know: an empty cell is not known, and never 0 (R-405). A sum of sums
 * lacks what these lack.
 */
export function lackedIn(
  block: Block | undefined,
  row: Row,
  key: string,
  above: readonly string[] = [],
): string[] {
  if (block?.type !== 'table' || above.includes(key)) return [];
  const column = block.columns.find((c) => c.key === key);
  const of = column?.kind === 'sum' ? (column.of ?? []) : [];
  const lacked = new Set(of.flatMap((k) => lackedIn(block, row, k, [...above, key])));
  return lacked.size === 0 && amountOf(row[key]) === null ? [key] : [...lacked];
}

/** Whether a number in a row is the sum of only a part of what it is of. */
export const isPart = (block: Block | undefined, row: Row, key: string): boolean =>
  block?.type === 'table' &&
  block.columns.some((c) => c.key === key && c.kind === 'sum' && c.of !== undefined) &&
  !isEmpty(row[key]) &&
  lackedIn(block, row, key).length > 0;

/**
 * A row as it is ranked, filtered and drawn by its numbers: a sum that lacks a part stands there like an empty cell, or
 * a row would win by what nobody knows of it. Only a sum over the rows still counts it, and says that it is not whole.
 */
export function judged(block: Block | undefined): (row: Row) => Row {
  const sums = block?.type === 'table' ? block.columns.filter((c) => c.kind === 'sum') : [];
  if (sums.length === 0) return (row) => row;
  return (row) => {
    const parts = sums.filter((c) => isPart(block, row, c.key));
    return parts.length === 0 ? row : { ...row, ...Object.fromEntries(parts.map((c) => [c.key, null])) };
  };
}

export const refName = (of: RowsRef): string => of.block ?? of.source ?? '';

/** The same object without some of its fields. */
export const omit = <T extends object, K extends keyof T>(from: T, ...keys: K[]): Omit<T, K> =>
  Object.fromEntries(Object.entries(from).filter(([k]) => !keys.includes(k as K))) as Omit<T, K>;
