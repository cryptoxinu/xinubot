import type { Decimal } from '../decimal.ts';
import { compare, parse } from '../decimal.ts';
import type { Value } from '../grid.ts';
import { wrong } from '../limits.ts';
import type { ColumnInfo, Why } from '../types.ts';

export const OPS = [
  ...(['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] as const),
  ...(['contains', 'in', 'empty', 'not_empty'] as const),
] as const;
export type Op = (typeof OPS)[number];
type Plain = string | number | boolean;
/** The conditions of the trackers (L24), here on the cells of a column. */
export interface Condition {
  field: string;
  op: Op;
  value?: Plain | Plain[];
}

/** One text for what a reader takes as the same word: `Lamp`, `lamp ` and `LAMP`. */
export const folded = (text: string): string =>
  text.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLowerCase();

/** True, false, or why the cell cannot say. */
export type Verdict = boolean | Why;
export type Test = (v: Value) => Verdict;

const isMoment = (v: Value): boolean => v.kind === 'date' || v.kind === 'datetime';
const DAY = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?)?$/;

const withSeconds = (moment: string): string => (moment.length === 16 ? `${moment}:00` : moment);

/** What a condition compares with, read once by the type of its column. */
type Sought =
  | { kind: 'number'; n: Decimal; text: string }
  | { kind: 'moment'; text: string }
  | { kind: 'bool'; text: string }
  | { kind: 'text'; text: string };

function soughtIn(value: Plain, info: ColumnInfo): Sought {
  const text = String(value).trim();
  if (typeof value === 'boolean' || (info.type === 'bool' && /^(?:true|false)$/i.test(text)))
    return { kind: 'bool', text: text.toLowerCase() };
  if (info.type === 'date' || info.type === 'datetime') {
    if (!DAY.test(text))
      throw wrong(`"${info.name}" holds days: give one as 2026-03-31 or 2026-03-31T08:00:00`);
    return { kind: 'moment', text: withSeconds(text) };
  }
  const n = parse(text);
  if (n !== null && (typeof value === 'number' || info.type !== 'text')) return { kind: 'number', n, text };
  if (info.type === 'number' || info.type === 'percent')
    throw wrong(`"${info.name}" holds numbers: give the digits with a point, as 1234.5`);
  return info.type === 'mixed' && DAY.test(text)
    ? { kind: 'moment', text }
    : { kind: 'text', text: folded(text) };
}

/** Null when the two are of different kinds, so that one cannot be over or under the other. */
function order(v: Value, s: Sought): number | null {
  if (s.kind === 'number') {
    const n = v.kind === 'number' ? parse(v.text) : null;
    return n === null ? null : compare(n, s.n);
  }
  if (s.kind === 'moment') {
    if (!isMoment(v)) return null;
    // A day without a time stands for the whole of it.
    const own = s.text.includes('T')
      ? v.text.padEnd(s.text.length, 'T00:00:00'.slice(v.text.length - 10))
      : v.text.slice(0, 10);
    return own < s.text ? -1 : own > s.text ? 1 : 0;
  }
  if (s.kind === 'bool')
    return v.kind === 'bool' ? Number(v.text === 'true') - Number(s.text === 'true') : null;
  if (v.kind !== 'text') return null;
  const own = folded(v.text);
  return own < s.text ? -1 : own > s.text ? 1 : 0;
}

/** Whether a cell has the sought value. A mark such as `0815` in a column of text is found by exactly its signs. */
function same(v: Value, s: Sought): boolean {
  const by = order(v, s);
  return by === null ? s.kind === 'number' && v.kind === 'text' && v.text.trim() === s.text : by === 0;
}

export function testOf(c: Condition, info: ColumnInfo): Test {
  const values = c.value === undefined ? [] : Array.isArray(c.value) ? c.value : [c.value];
  const isBare = c.op === 'empty' || c.op === 'not_empty';
  if (isBare !== (values.length === 0))
    throw wrong(`${c.op} on "${info.name}" ${isBare ? 'takes no value' : 'needs a value'}`);
  if (c.op !== 'in' && Array.isArray(c.value)) throw wrong(`only the operator in takes a list, not ${c.op}`);
  const whenKnown =
    (test: (v: Value) => Verdict): Test =>
    (v) =>
      v.status === 'ok' || v.status === 'cached' ? test(v) : v.status;
  if (isBare) return whenKnown((v) => (v.kind === 'empty') === (c.op === 'empty'));
  if (c.op === 'contains') {
    const part = folded(String(values[0]));
    return whenKnown((v) => folded(v.text).includes(part));
  }
  const sought = values.map((v) => soughtIn(v, info));
  const [first] = sought;
  if (first === undefined) throw wrong('a list of values may not be empty');
  if (c.op === 'eq' || c.op === 'in') return whenKnown((v) => sought.some((s) => same(v, s)));
  if (c.op === 'ne') return whenKnown((v) => !same(v, first));
  const { op } = c;
  return whenKnown((v) => {
    // Nothing is neither over nor under a value.
    if (v.kind === 'empty') return false;
    const by = order(v, first);
    if (by === null) return 'not_a_number';
    return op === 'lt' ? by < 0 : op === 'lte' ? by <= 0 : op === 'gt' ? by > 0 : by >= 0;
  });
}
