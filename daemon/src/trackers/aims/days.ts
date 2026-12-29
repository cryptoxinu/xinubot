import { dayWords } from '../../capture/entry.ts';
import { numbersAt } from '../../capture/numbers.ts';
import { tokensOf } from '../../capture/tokens.ts';
import { type Decimal, compare, parse } from '../../documents/decimal.ts';
import { namesDay, namesMonth, namesWeekday } from '../../memory/days-said.ts';
import { refuse } from '../refuse.ts';
import { isDay } from '../values.ts';
import { EVERY, type Every, type What } from './types.ts';

const dateOf = (day: string): Temporal.PlainDate => Temporal.PlainDate.from(day);
export const plusDays = (day: string, days: number): string => dateOf(day).add({ days }).toString();
/** How many days lie between them. */
export const daysTo = (from: string, to: string): number =>
  dateOf(from).until(dateOf(to), { largestUnit: 'day' }).days;

/** The first and the last day of the week, the month, the quarter or the year in which a day is. */
export function periodOf(every: Every, day: string): { from: string; to: string } {
  const d = dateOf(day);
  const [first, long] = {
    week: [d.subtract({ days: d.dayOfWeek - 1 }), { days: 7 }] as const,
    month: [d.with({ day: 1 }), { months: 1 }] as const,
    quarter: [d.with({ month: d.month - ((d.month - 1) % 3), day: 1 }), { months: 3 }] as const,
    year: [d.with({ month: 1, day: 1 }), { years: 1 }] as const,
  }[every];
  return { from: first.toString(), to: first.add(long).subtract({ days: 1 }).toString() };
}

/** No aim is for longer. */
const MOST_YEARS = 10;
const UNITS = { day: 'days', week: 'weeks', month: 'months', year: 'years' } as const;
const FORMS =
  'is one of 2027-06-30, this_week, this_month, this_quarter, this_year, next_week, next_month, next_quarter, next_year, month:6, weekday:5, "in:3 months"';

/** A frequency needs more than the name of a unit. "This week" alone never means "every week". */
export function namesRecurrence(words: string, every: Every): boolean {
  const frequency = every === 'year' ? 'yearly|annually' : every + 'ly';
  return new RegExp(`\\b(?:(?:a|each|every|per)\\s+${every}|${frequency})\\b`, 'i').test(words);
}

interface Part {
  from: number;
  to: number;
  word: string;
  figures: Decimal[];
}

/** Keep a spoken number together, just like a number written in digits. */
export function partsOf(text: string): Part[] {
  const tokens = tokensOf(text);
  const parts: Part[] = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === undefined) break;
    const readings = numbersAt(tokens, i);
    const end = Math.max(i + 1, ...readings.map((x) => x.to));
    const figures = readings.flatMap((x) => (x.to === end ? [x.value] : []));
    parts.push({ ...token, to: tokens[end - 1]?.to ?? token.to, figures });
    i = end;
  }
  return parts;
}

/** A length of time has both a number and its unit together. */
function namesSpan(words: string, count: number, unit: string): boolean {
  const parts = partsOf(words);
  return parts.some(({ word, figures }, i) => {
    const next = parts[i + 1]?.word;
    if (next !== unit && next !== unit + 's') return false;
    if (count === 1 && word === 'a') return true;
    return figures.some((d) => compare(d, { c: BigInt(count), e: 0 }) === 0);
  });
}

type Time = Pick<What, 'since' | 'from' | 'until' | 'within'>;
/**
 * The days of an aim, by what the model has read in the words of the owner. Code finds the day, so the model counts none,
 * and what the words name themselves has to agree with it. "By June" is until its last day, which the owner reads.
 */
export function timeOf(until: string, words: string, today: string): Time {
  const odd = (): never => refuse('until', 'is another day than the words of the owner name');
  const named = /^(this|next)_(week|month|quarter|year)$/.exec(until);
  if (named !== null) {
    const every = EVERY.find((e) => e === named[2]) ?? 'year';
    if (!new RegExp(`\\b${named[1]}\\s+${every}\\b`, 'i').test(words)) odd();
    const now = periodOf(every, today);
    const at = named[1] === 'this' ? now : periodOf(every, plusDays(now.to, 1));
    return { since: at.from, from: at.from > today ? at.from : today, until: at.to, within: every };
  }
  const last = ((): string => {
    const [kind = '', rest = ''] = until.split(':');
    if (kind === 'month' && /^(?:[1-9]|1[0-2])$/.test(rest)) {
      if (!namesMonth(words, Number(rest))) odd();
      const first = dateOf(today).with({ day: 1 });
      const ahead = (Number(rest) - first.month + 12) % 12;
      return periodOf('month', first.add({ months: ahead }).toString()).to;
    }
    if (kind === 'weekday' && /^[1-7]$/.test(rest)) {
      if (!namesWeekday(words, Number(rest))) odd();
      return plusDays(today, ((Number(rest) - dateOf(today).dayOfWeek + 6) % 7) + 1);
    }
    const span = /^(\d{1,3}) (day|week|month|year)s?$/.exec(rest);
    if (kind === 'in' && span !== null) {
      const [, count = '', unit = 'day'] = span;
      if (!namesSpan(words, Number(count), unit)) odd();
      const long = UNITS[unit as keyof typeof UNITS];
      return dateOf(today)
        .add({ [long]: Number(count) })
        .toString();
    }
    if (!isDay(until)) return refuse('until', FORMS);
    return namesDay(words, until, today) ? until : odd();
  })();
  if (last < today) refuse('until', 'is over already');
  if (last > dateOf(today).add({ years: MOST_YEARS }).toString())
    refuse('until', `is at most ${MOST_YEARS} years away`);
  return { since: today, from: today, until: last };
}

/** Whether a text says this number, in digits or in words. */
export function saysNumber(text: string, n: number): boolean {
  const wanted = parse(String(n));
  return wanted !== null && partsOf(text).some((p) => p.figures.some((d) => compare(d, wanted) === 0));
}

/** The days that count on a day: those of the whole aim, or of its week, month or year in which that day is. */
export function spanOn(what: What, day: string): Pick<What, 'since' | 'from' | 'until' | 'start'> {
  const { every, since, from, until, start } = what;
  if (every === undefined || day <= since) {
    const first = every === undefined ? until : periodOf(every, from).to;
    return { since, from, start, ...(first === undefined ? {} : { until: earlier(first, until) }) };
  }
  // After the deadline the last period still supplies the final count.
  const now = periodOf(every, earlier(day, until));
  // The first of them can have begun before the owner said it.
  if (now.from <= from) return { since, from, start, until: earlier(now.to, until) };
  return { since: now.from, from: now.from, start: 0, until: earlier(now.to, until) };
}
const earlier = (a: string, b: string | undefined): string => (b !== undefined && b < a ? b : a);

/** "this year", "every week", "by 30 June". Empty: there is no time to it. */
export function timeWords(what: Pick<What, 'every' | 'until' | 'within'>, today: string): string {
  const { every, until, within } = what;
  if (every !== undefined)
    return `every ${every}${until === undefined ? '' : ` until ${dayOn(until, today)}`}`;
  if (until === undefined) return '';
  if (within !== undefined && periodOf(within, today).to === until) return `this ${within}`;
  return `by ${dayOn(until, today)}`;
}
/** `31 December 2026`. */
export const fullDay = (day: string): string => dayWords(day, '1970-01-01');
const dayOn = (day: string, today: string): string => (day === today ? 'today' : dayWords(day, today));
