import { short } from '../answer.ts';
import { currencyOf } from '../formats.ts';
import { dateText, fullMoment } from '../dates.ts';
import { type Decimal, compare, parse, scaled } from '../decimal.ts';
import type { Value } from '../grid.ts';
import { type DocFault, wrong } from '../limits.ts';
import { numberText } from '../numbers.ts';
import { type Period, isSamePeriod, isSureYear, periodOf, rankOf } from '../periods.ts';
import { listed, plural } from '../telling.ts';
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
  /** Its different texts, each with one cell that holds it. */
  texts(): ReadonlyMap<string, string>;
  /** What its cells hold, without those that hold nothing. */
  values(): Iterable<Value>;
}

const isMoment = (v: Value): boolean => v.kind === 'date' || v.kind === 'datetime';
const DAY = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?)?$/;
const isDay = (text: string): boolean => DAY.test(text) && dateText(text) !== null;
/** A day alone is sought as the whole of it. */
const momentSought = (text: string): Sought => ({
  kind: 'moment',
  text: text.includes('T') ? fullMoment(text) : text,
});
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const QUARTER = /^\d{4}-Q[1-4]$/;

/** What the texts of a column say when they name months, quarters or weeks. */
interface Times {
  grain: Period['grain'];
  hasYear: boolean;
  /** Every one of them, each with a year or each without. */
  isWhole: boolean;
}
function timesOf(c: Compared): Times | null {
  if (c.part !== null || (c.info.type !== 'text' && c.info.type !== 'mixed')) return null;
  const all = [...c.texts().keys()];
  const found = all.flatMap((t) => periodOf(t) ?? []);
  const [first] = found;
  if (first === undefined || found.length * 2 < all.length) return null;
  const same = found.filter((p) => p.grain === first.grain);
  if (same.length * 2 < all.length) return null;
  const years = same.filter((p) => p.year !== null).length;
  return {
    ...{ grain: first.grain, hasYear: years > 0 },
    isWhole: same.length === all.length && (years === 0 || years === all.length),
  };
}

/** What a condition compares with, read once by the type of its column. */
type Sought =
  | { kind: 'number'; n: Decimal; text: string; isMark: boolean }
  | { kind: 'period'; period: Period; text: string }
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
      if (!(c.part === 'month' ? MONTH : QUARTER).test(sought)) throw refusal(c);
      const period = periodOf(sought);
      if (period !== null) return { kind: 'period', period, text: folded(sought) };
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
function soughtIn(value: Plain, c: Compared, times: Times | null): Sought {
  const text = String(value).trim();
  if (c.part !== null) return partSought(value, text, c);
  const { type } = c.info;
  if (times !== null && (type === 'text' || type === 'mixed')) {
    const period = periodOf(text);
    // A bare 6 is June among months without a year.
    const n = /^\d{1,2}$/.test(text) && !times.hasYear ? Number(text) : 0;
    if (period?.grain === times.grain) return { kind: 'period', period, text: folded(text) };
    if (n > 0) return { kind: 'period', period: { grain: times.grain, year: null, n, isShort: false }, text };
  }
  const isTruth = typeof value === 'boolean' || /^(?:true|false)$/i.test(text);
  if (type === 'bool' ? !isTruth : typeof value === 'boolean' && type !== 'mixed' && type !== 'empty')
    throw refusal(c);
  if (type === 'bool' || typeof value === 'boolean') return { kind: 'bool', text: text.toLowerCase() };
  if (type === 'date' || type === 'datetime') {
    if (!isDay(text)) throw refusal(c);
    return momentSought(text);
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
  if (isDay(text)) return momentSought(text);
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
  if (s.kind === 'period') {
    const p = v.kind === 'text' ? periodOf(v.text) : null;
    if (p?.grain !== s.period.grain || (p.year === null) !== (s.period.year === null)) return null;
    return rankOf(p) - rankOf(s.period);
  }
  if (s.kind === 'moment') {
    if (!isMoment(v)) return null;
    // Beside a time, a day without one stands for its beginning.
    const own = s.text.includes('T') ? fullMoment(v.text) : v.text.slice(0, 10);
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
  if (s.kind === 'period') {
    if (v.kind !== 'text') return false;
    const p = periodOf(v.text);
    // A month without a year beside one with it: most likely the same. `doubtsOf` tells it.
    return folded(v.text) === s.text || (p !== null && isSamePeriod(p, s.period) !== false);
  }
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
  const times = timesOf(c);
  const sought = values.map((v) => soughtIn(v, c, times));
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
  // Texts have the order of their letters, in which 9 cm stands over 50. Only times have one of their own.
  if (c.info.type === 'text' || first.kind === 'text' || first.kind === 'period') {
    const isInTime = first.kind === 'period' && (first.period.year !== null) === (times?.hasYear ?? true);
    if (!isInTime || (c.part === null && times?.isWhole !== true)) throw refusal(c);
  }
  return whenKnown((v) => {
    // Nothing is neither over nor under a value.
    if (v.kind === 'empty') return false;
    const by = order(v, first);
    if (by === null) return 'not_a_number';
    return op === 'lt' ? by < 0 : op === 'lte' ? by <= 0 : op === 'gt' ? by > 0 : by >= 0;
  });
}

/** So many different texts are compared closely. */
const MOST_TEXTS = 20_000;
/** The letters and digits alone: `0170 123-45` and `017012345`. */
const squeezed = (text: string): string => folded(text).replaceAll(/[^\p{L}\p{N}]+/gu, '');
/**
 * What speaks against taking the answer of a condition as it is: a value that no cell has, cells that nearly have it,
 * and months whose year is a guess. For the operators that ask for a value and not for an order.
 */
export function doubtsOf(op: Op, value: Plain | Plain[] | undefined, c: Compared): string[] {
  if (c.part === null && c.info.type === 'percent') return bareOnes(op, value, c);
  if (c.part !== null || value === undefined || (c.info.type !== 'text' && c.info.type !== 'mixed'))
    return [];
  if (op !== 'eq' && op !== 'in' && op !== 'ne' && op !== 'contains') return isGuessed(c) ?? [];
  const all = [...c.texts()];
  if (all.length === 0) return [];
  // Whether one is there is asked of all of them, what comes near it of the first ones.
  const texts = all.slice(0, MOST_TEXTS);
  const times = timesOf(c);
  const cell = ([text, ref]: [string, string]): string => `${ref} is ${JSON.stringify(short(text, 60))}`;
  const quoted = (some: readonly string[]): string =>
    listed(
      some.map((t) => JSON.stringify(short(t, 60))),
      3,
    );
  const lines: string[] = [];
  for (const one of Array.isArray(value) ? value : [value]) {
    const said = String(one).trim();
    const name = JSON.stringify(short(said, 60));
    if (op === 'contains') {
      // A piece that nothing holds is no doubt, but for a time that the cells write in another form.
      const isTime = periodOf(said) !== null || dateText(said) !== null;
      if (isTime && times !== null && !all.some(([t]) => folded(t).includes(folded(said))))
        lines.push(
          `No cell of "${c.label}" contains ${name}; ${texts.slice(0, 2).map(cell).join(', ')}. Use eq or in.`,
        );
      continue;
    }
    const s = soughtIn(one, c, times);
    if (s.kind === 'moment' || s.kind === 'bool') continue;
    const met = all.filter(([text]) => same({ kind: 'text', text, status: 'ok' }, s, c.info) === true);
    const [own, taken] = [squeezed(said), new Set(met)];
    const near = texts.filter((t) => own !== '' && squeezed(t[0]) === own && !taken.has(t));
    if (met.length === 0) {
      if (s.kind === 'number' && c.info.type === 'mixed') continue;
      const alike = near.length > 0 ? near : texts.filter(([t]) => isAlike(squeezed(t), own));
      lines.push(
        `No cell of "${c.label}" is ${name}. ${alike.length > 0 ? 'Near it' : 'As an example'}: ${(alike.length > 0 ? alike : texts).slice(0, 3).map(cell).join(', ')}.`,
      );
      continue;
    }
    if (near.length > 0)
      lines.push(
        `${plural(near.length, 'other text')} of "${c.label}" ${near.length === 1 ? 'is' : 'are'} nearly ${name} and ${near.length === 1 ? 'was' : 'were'} not taken as it: ${near.slice(0, 3).map(cell).join(', ')}.`,
      );
    if (s.kind !== 'period') continue;
    const periods = met.map(([t]) => ({ t, p: periodOf(t) }));
    const open = periods.filter(({ p }) => p !== null && (p.year === null) !== (s.period.year === null));
    if (s.period.year === null && new Set(open.map(({ p }) => p?.year)).size > 1)
      lines.push(`${name} was taken for that of every year: ${quoted(open.map(({ t }) => t))}.`);
    else if (s.period.year !== null && open.length > 0)
      lines.push(
        `"${c.label}" does not name the year of ${quoted(open.map(({ t }) => t))}; it was taken for ${name}.`,
      );
    if (!s.period.isShort && periods.some(({ p }) => p?.isShort === true))
      lines.push(...(isGuessed(c) ?? []));
  }
  return lines;
}
/** Among shares a bare 1 is all of it, and whoever thinks in percent means one hundredth. */
function bareOnes(op: Op, value: Plain | Plain[] | undefined, c: Compared): string[] {
  const all = value === undefined || op === 'contains' ? [] : Array.isArray(value) ? value : [value];
  const isBare = (v: Plain): boolean => /^-?1(?:\.0*)?$/.test(String(v).trim());
  if (!all.some(isBare)) return [];
  const as = (one: string): Test => {
    const said = all.map((v) => (isBare(v) ? String(v).trim().replace(/1.*$/, one) : v));
    return testOf(op, Array.isArray(value) ? said : said[0], c);
  };
  const [whole, hundredth] = [as('100%'), as('1%')];
  for (const v of c.values())
    if (whole(v) !== hundredth(v))
      return [
        `"${c.label}" holds shares, so 1 was read as 100%. Say "1%" if one percent is meant, or "100%" if that is right.`,
      ];
  return [];
}
const isAlike = (a: string, b: string): boolean =>
  a !== '' &&
  b !== '' &&
  (a.includes(b) || b.includes(a) || (a.length > 3 && a.slice(0, 4) === b.slice(0, 4)));
const isShortMonth = (p: Period | null): boolean => p?.isShort === true && p.grain === 'month';
/** `Mar-24` can be a day of March and the year 2024. */
function isGuessed(c: Compared): string[] | null {
  const guessed = [...c.texts().keys()].filter((t) => isShortMonth(periodOf(t)) && /^\p{L}/u.test(t));
  const [first] = guessed;
  return first === undefined || isSureYear(guessed)
    ? null
    : [
        `"${c.label}" has ${JSON.stringify(first)}, which was taken for a month and the year ${periodOf(first)?.year ?? ''}.`,
      ];
}
