import { currencyOf } from '../formats.ts';
import { dateText } from '../dates.ts';
import { type Decimal, compare, parse, scaled } from '../decimal.ts';
import type { Value } from '../grid.ts';
import { type DocFault, wrong } from '../limits.ts';
import { numberText } from '../numbers.ts';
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

export const PARTS = ['year', 'quarter', 'month', 'day', 'unit'] as const;
export type Part = (typeof PARTS)[number];

/** True, false, or why the cell cannot say. */
export type Verdict = boolean | Why;
export type Test = (v: Value) => Verdict;

/** What a condition has to know of the column, or of the part of one, that it looks at. */
export interface Compared {
  label: string;
  info: ColumnInfo;
  part: Part | null;
  units: readonly string[];
  /** One of its cells for a reader, as `B2 is 2026-03-31`. Empty when it holds nothing. */
  example(): string;
  /** Whether all of its cells that hold something are so. */
  every(is: (v: Value) => boolean): boolean;
}

const isMoment = (v: Value): boolean => v.kind === 'date' || v.kind === 'datetime';
const DAY = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?)?$/;
const isDay = (text: string): boolean => DAY.test(text) && dateText(text) !== null;
const withSeconds = (moment: string): string => (moment.length === 16 ? `${moment}:00` : moment);
/** Texts that stand in the order of time when they stand in that of their signs. */
const IN_ORDER = [/^\d{4}-(?:0[1-9]|1[0-2])$/, /^\d{4}-Q[1-4]$/, /^\d{4}-W[0-5]\d$/];

/** What a condition compares with, read once by the type of its column. */
type Sought =
  | { kind: 'number'; n: Decimal; text: string; isMark: boolean }
  | { kind: 'moment' | 'bool' | 'text'; text: string };

/** How a value for this column has to be written. */
function formOf(c: Compared): string {
  switch (c.part) {
    case 'year':
      return 'is a year: give it as 2026';
    case 'quarter':
      return 'is told as 2026-Q1. For one quarter of several years use in with each of them';
    case 'month':
      return 'is told as 2026-03. For one month of several years use in with each of them';
    case 'day':
      return 'holds days: give one as 2026-03-31';
    case 'unit':
      return `is one of ${c.units.map((u) => (u === '' ? 'nothing' : `"${u}"`)).join(', ')}`;
    case null:
  }
  switch (c.info.type) {
    case 'date':
    case 'datetime':
      return 'holds days: give one as 2026-03-31 or 2026-03-31T08:00:00';
    case 'percent':
      return 'holds shares: give 5 percent as "5%" or 0.05';
    case 'bool':
      return 'holds true or false: give one of these';
    case 'mixed':
      return 'holds several kinds: give a number as 1234.5 and a day as 2026-03-31';
    case 'number':
      return 'holds numbers: give the digits with a point, as 1234.5';
    case 'text':
    case 'empty':
      return 'holds text, which has no order. Use eq, in or contains';
  }
}
const refusal = (c: Compared): DocFault => {
  const example = c.example();
  return wrong(`"${c.label}" ${formOf(c)}${example === '' ? '' : `. ${example}`}`);
};

const READ_HINT: Partial<Record<string, string>> = {
  ambiguous_decimal:
    'Its commas and points can be read two ways. Say how with read: [{column, decimal: "," or "."}]',
  ambiguous_date:
    'Its days can be read two ways. Say how with read: [{column, dates: "dmy", "mdy" or "ymd"}]',
  leading_zeros: 'It has numbers with a zero in front, so they are marks and not amounts',
  long_digits: 'It has numbers of more than 15 digits, so they are marks and not amounts',
};
export const hintOf = (info: ColumnInfo): string | undefined =>
  info.note === undefined ? undefined : READ_HINT[info.note];
/** Whether nobody knows yet what the cells of a column say. */
export const isOpen = (info: ColumnInfo): boolean =>
  info.note === 'ambiguous_date' || info.note === 'ambiguous_decimal';
export function checkOpen(label: string, info: ColumnInfo, what: string): void {
  if (isOpen(info)) throw wrong(`"${label}" cannot be ${what} as it is. ${hintOf(info) ?? ''}`);
}

function partSought(value: Plain, text: string, c: Compared): Sought {
  switch (c.part) {
    case 'year': {
      const n = /^\d{4}$/.test(text) ? parse(text) : null;
      if (n === null) throw refusal(c);
      return { kind: 'number', n, text, isMark: false };
    }
    case 'quarter':
    case 'month': {
      const sought = text.toUpperCase();
      if (!IN_ORDER[c.part === 'month' ? 0 : 1]?.test(sought)) throw refusal(c);
      return { kind: 'text', text: folded(sought) };
    }
    case 'unit': {
      const unit = currencyOf(text) ?? text;
      if (currencyOf(text) === null && !c.units.some((u) => folded(u) === folded(text))) throw refusal(c);
      return { kind: 'text', text: folded(unit) };
    }
    case 'day':
    case null:
      if (typeof value !== 'string' || !isDay(text) || text.length !== 10) throw refusal(c);
      return { kind: 'moment', text };
  }
}

/** Reads the value as what the column holds, or refuses with the form that is expected. */
function soughtIn(value: Plain, c: Compared): Sought {
  const text = String(value).trim();
  if (c.part !== null) return partSought(value, text, c);
  const { type } = c.info;
  const isTruth = typeof value === 'boolean' || /^(?:true|false)$/i.test(text);
  if (type === 'bool' ? !isTruth : typeof value === 'boolean' && type !== 'mixed' && type !== 'empty')
    throw refusal(c);
  if (type === 'bool' || typeof value === 'boolean') return { kind: 'bool', text: text.toLowerCase() };
  if (type === 'date' || type === 'datetime') {
    if (!isDay(text)) throw refusal(c);
    return { kind: 'moment', text: withSeconds(text) };
  }
  if (type === 'percent') {
    const m = /^(-?[\d.]+)\s*%$/.exec(text);
    const n = parse(m?.[1] ?? text);
    // A bare 5 can be 5 percent or 500.
    if (n === null || (m === null && Math.abs(Number(text)) > 1)) throw refusal(c);
    return { kind: 'number', n: m === null ? n : scaled(n, 2), text, isMark: false };
  }
  const n = parse(text);
  if (n !== null) return { kind: 'number', n, text, isMark: typeof value === 'string' };
  if (type === 'number') throw refusal(c);
  if (type !== 'mixed') return { kind: 'text', text: folded(text) };
  if (isDay(text)) return { kind: 'moment', text: withSeconds(text) };
  // A day or a number in a form of its own would meet none of the days and numbers.
  if (dateText(text) !== null || numberText(text) !== null) throw refusal(c);
  return { kind: 'text', text: folded(text) };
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

/** The number at the front of a text: 9 of `9 cm`. */
function leading(text: string): Decimal | null {
  const n = numberText(text);
  const digits = n?.point ?? n?.comma ?? /^[+-]?\d+(?:\.\d+)?(?!\d)/.exec(text.trim())?.[0];
  return digits == null ? null : parse(digits);
}
/** Whether a cell has the sought value. A mark such as `0815` in a column of text is found by exactly its signs. */
function same(v: Value, s: Sought, info: ColumnInfo): Verdict {
  const by = order(v, s);
  if (by !== null) return by === 0;
  if (v.kind !== 'text') {
    // A bare number among days can be one of them, and a day is no word.
    return s.kind === 'moment' && v.kind === 'number' ? 'ambiguous' : false;
  }
  const text = v.text.trim();
  if (s.kind === 'number') {
    if (text === s.text) return true;
    // Marks are compared by their signs, once the question gives one as a mark.
    if (s.isMark && (info.note === 'leading_zeros' || info.note === 'long_digits')) return false;
    const own = leading(text);
    return own !== null && compare(own, s.n) === 0 ? 'ambiguous' : false;
  }
  return s.kind === 'moment' && /^\d/.test(text) ? 'ambiguous' : false;
}

/** A piece of a text. In a column of days or numbers only what can stand there. */
function containing(value: Plain, c: Compared): (v: Value) => boolean {
  const part = folded(String(value));
  const { type } = c.info;
  const isRight =
    c.part === 'quarter' || c.part === 'month' || c.part === 'day' || type === 'date' || type === 'datetime'
      ? /^[\dt:q-]+$/.test(part)
      : type === 'number' || type === 'percent'
        ? type === 'number' && /^-?[\d.]+$/.test(part)
        : type !== 'bool';
  if (part === '') throw wrong(`contains on "${c.label}" needs a text`);
  if (!isRight) throw refusal(c);
  return (v) => folded(v.text).includes(part);
}

/**
 * The one place that says whether a condition can be compared with the cells of a column. What cannot is refused with
 * the form that is expected and an example, so that "none" always means that no cell meets it.
 */
export function testOf(op: Op, value: Plain | Plain[] | undefined, c: Compared): Test {
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
  const isBare = op === 'empty' || op === 'not_empty';
  if (isBare !== (values.length === 0))
    throw wrong(`${op} on "${c.label}" ${isBare ? 'takes no value' : 'needs a value'}`);
  if (op !== 'in' && Array.isArray(value)) throw wrong(`only the operator in takes a list, not ${op}`);
  const whenKnown =
    (test: (v: Value) => Verdict): Test =>
    (v) =>
      v.status !== 'ok' && v.status !== 'cached' ? v.status : v.kind === 'bad' ? 'not_a_number' : test(v);
  if (isBare) return whenKnown((v) => (v.kind === 'empty') === (op === 'empty'));
  const [one] = values;
  if (op === 'contains' && one !== undefined) return whenKnown(containing(one, c));
  checkOpen(c.label, c.info, 'compared');
  const sought = values.map((v) => soughtIn(v, c));
  const [first] = sought;
  if (first === undefined) throw wrong('a list of values may not be empty');
  const isAny = (v: Value): Verdict => {
    const all = sought.map((s) => same(v, s, c.info));
    return all.includes(true) || (all.find((x) => typeof x === 'string') ?? false);
  };
  if (op === 'eq' || op === 'in') return whenKnown(isAny);
  if (op === 'ne')
    return whenKnown((v) => {
      const is = isAny(v);
      return typeof is === 'string' ? is : !is;
    });
  if (first.kind === 'bool') throw refusal(c);
  if (c.info.type === 'text' || first.kind === 'text') {
    // Texts have the order of their letters, in which 9 cm stands over 50.
    const raw = String(one).trim().toUpperCase();
    const form = IN_ORDER.find((f) => f.test(raw));
    if (form === undefined || !c.every((v) => v.kind === 'text' && form.test(v.text.trim().toUpperCase())))
      throw refusal(c);
  }
  return whenKnown((v) => {
    // Nothing is neither over nor under a value.
    if (v.kind === 'empty') return false;
    const by = order(v, first);
    if (by === null) return 'not_a_number';
    return op === 'lt' ? by < 0 : op === 'lte' ? by <= 0 : op === 'gt' ? by > 0 : by >= 0;
  });
}
