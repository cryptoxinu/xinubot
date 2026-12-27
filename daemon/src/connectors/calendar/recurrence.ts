import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { textIn } from '../shared/api-reader.ts';
import { type Lasts, lasting } from './clock.ts';
import {
  type EventTime,
  type TimeRange,
  dayAfter,
  dayIn,
  instantOf,
  isThere,
  midnightOf,
  utcOf,
} from './time.ts';
import type { EventChanges, FoundEvent } from './types.ts';

const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
type Day = (typeof DAYS)[number];
const NUMBER = new Map<string, number>(DAYS.map((d, i) => [d, i + 1]));
const EVERY = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;

/** A rule of RFC 5545, as far as people make them. Nothing that this cannot say is ever read as something else. */
export interface Rule {
  every: (typeof EVERY)[number];
  interval: number;
  count?: number;
  /** A day, or an instant in UTC as `20270304T235959Z`, or a time on the clock of the event. */
  until?: string;
  /** `nth`: the second Monday is 2, the last Friday is -1. */
  byDay: { day: Day; nth?: number }[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  weekStart: Day;
}

/** Nobody here can say for certain which events this makes. The service may be able to. */
export class NotSaid extends Error {}

/**
 * How much is worked out in one look at a calendar, counted in days that are gone through. Whoever may put an event there
 * could else keep the daemon busy for as long as they like.
 */
export interface Budget {
  left: number;
}
const A_LOOK = 400_000;
export class TooMuch extends Error {}
export const newBudget = (left = A_LOOK): Budget => ({ left });
export function spend(b: Budget, days: number): void {
  b.left -= days;
  if (b.left < 0) throw new TooMuch('there is more to work out than one look takes');
}
/** How many days are gone through for one period of a rule. */
const COSTS = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 } as const;

const notSaid = (what: string): never => {
  throw new XinuError('unsupported', `this way of repeating cannot be kept: ${what}`, { reason: 'rule' });
};
const wrong = (what: string): never => {
  throw new XinuError('invalid_argument', what, { field: 'recurrence' });
};

/** `20270304`, or with a time behind it: one that the calendar and the clock know. */
function isMoment(text: string): boolean {
  const [, y, m, d, time] =
    /^(\d{4})(\d{2})(\d{2})(?:T((?:[01]\d|2[0-3])[0-5]\d[0-5]\d)Z?)?$/.exec(text) ?? [];
  if (y === undefined || (text.length > 8 && time === undefined)) return false;
  try {
    Temporal.PlainDate.from(`${y}-${m}-${d}`, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}
/** Reads `RRULE:FREQ=WEEKLY;BYDAY=MO`. */
export function parseRule(text: string): Rule {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length !== 1) return notSaid('more than one rule');
  const given = new Map<string, string>();
  for (const part of (lines[0] ?? '')
    .replace(/^RRULE:/i, '')
    .split(';')
    .filter((x) => x !== '')) {
    const [name = '', value] = part.split('=', 2);
    if (value === undefined || value === '') return wrong('give a rule such as FREQ=WEEKLY;BYDAY=MO');
    given.set(name.toUpperCase(), value.toUpperCase());
  }
  const take = (name: string): string | undefined => {
    const v = given.get(name);
    given.delete(name);
    return v;
  };
  const whole = (name: string, text: string, least: number, most: number): number => {
    const n = Number(text);
    return /^[+-]?\d{1,4}$/.test(text) && n >= least && n <= most ? n : wrong(`${name} has no such value`);
  };
  const numbers = (name: string, least: number, most: number): number[] =>
    (take(name)?.split(',') ?? []).map((x) => {
      const n = whole(name, x, least, most);
      return n === 0 ? wrong(`${name} has no such value`) : n;
    });
  const freq = take('FREQ') ?? '';
  const every = EVERY.find((x) => x === freq);
  if (every === undefined)
    return /^(?:SECONDLY|MINUTELY|HOURLY)$/.test(freq) ? notSaid(freq) : wrong('the rule has no FREQ');
  const count = take('COUNT');
  const until = take('UNTIL');
  if (count !== undefined && until !== undefined) return wrong('a rule has COUNT or UNTIL, not both');
  if (until !== undefined && !isMoment(until)) return wrong('UNTIL is no day or time');
  const interval = take('INTERVAL');
  const weekStart = take('WKST');
  const byDay = (take('BYDAY')?.split(',') ?? []).map((x) => {
    const [, nth, day = ''] = /^([+-]?\d{1,2})?([A-Z]{2})$/.exec(x) ?? [];
    const named = DAYS.find((d) => d === day);
    if (named === undefined) return wrong(`BYDAY has no such day: ${x}`);
    if (nth !== undefined && Number(nth) === 0) return wrong(`BYDAY has no such day: ${x}`);
    return { day: named, ...(nth === undefined ? {} : { nth: whole('BYDAY', nth, -53, 53) }) };
  });
  const rule: Rule = {
    ...{ every, interval: interval === undefined ? 1 : whole('INTERVAL', interval, 1, 9999), byDay },
    ...(count === undefined ? {} : { count: whole('COUNT', count, 1, 9999) }),
    ...(until === undefined ? {} : { until }),
    byMonthDay: numbers('BYMONTHDAY', -31, 31),
    byMonth: numbers('BYMONTH', 1, 12),
    bySetPos: numbers('BYSETPOS', -366, 366),
    weekStart: DAYS.find((d) => d === weekStart) ?? 'MO',
  };
  const [left] = given.keys();
  if (left !== undefined) return notSaid(left);
  const counts = byDay.some((d) => d.nth !== undefined);
  if (counts && every !== 'MONTHLY' && !(every === 'YEARLY' && rule.byMonth.length > 0))
    return notSaid(`a counted day with ${every}`);
  if (every === 'WEEKLY' && rule.byMonthDay.length > 0) return wrong('BYMONTHDAY does not go with WEEKLY');
  return rule;
}
export function ruleText(r: Rule): string {
  const list = (name: string, all: readonly (string | number)[]): string[] =>
    all.length === 0 ? [] : [`${name}=${all.join(',')}`];
  return `RRULE:${[
    `FREQ=${r.every}`,
    ...(r.interval === 1 ? [] : [`INTERVAL=${r.interval}`]),
    ...(r.count === undefined ? [] : [`COUNT=${r.count}`]),
    ...(r.until === undefined ? [] : [`UNTIL=${r.until}`]),
    ...list('BYMONTH', r.byMonth),
    ...list('BYMONTHDAY', r.byMonthDay),
    ...list(
      'BYDAY',
      r.byDay.map((d) => `${d.nth ?? ''}${d.day}`),
    ),
    ...list('BYSETPOS', r.bySetPos),
    ...(r.weekStart === 'MO' ? [] : [`WKST=${r.weekStart}`]),
  ].join(';')}`;
}

// -- The days of a rule

const dayOf = (d: Temporal.PlainDate): Day => DAYS[d.dayOfWeek - 1] ?? 'MO';
const inMonth = (n: number, d: Temporal.PlainDate): boolean =>
  n > 0 ? d.day === n : d.day === d.daysInMonth + n + 1;
/** Whether this day is the nth of its weekday in the month. */
function isNth(nth: number, d: Temporal.PlainDate): boolean {
  return nth > 0 ? Math.ceil(d.day / 7) === nth : Math.ceil((d.daysInMonth - d.day + 1) / 7) === -nth;
}
const onDay = (r: Rule, d: Temporal.PlainDate): boolean =>
  r.byDay.length === 0 || r.byDay.some((x) => x.day === dayOf(d) && (x.nth === undefined || isNth(x.nth, d)));
const daysFrom = (d: Temporal.PlainDate, n: number): Temporal.PlainDate[] =>
  Array.from({ length: n }, (_, i) => d.add({ days: i }));

/** The days of the nth period of the rule, counted from that of the first day. */
function daysOf(r: Rule, first: Temporal.PlainDate, n: number): Temporal.PlainDate[] {
  const step = n * r.interval;
  const isMonth = (d: Temporal.PlainDate): boolean => r.byMonth.length === 0 || r.byMonth.includes(d.month);
  const ofMonth = (month: Temporal.PlainDate): Temporal.PlainDate[] => {
    if (!isMonth(month)) return [];
    const days = daysFrom(month.with({ day: 1 }), month.daysInMonth);
    if (r.byMonthDay.length > 0)
      return days.filter((d) => r.byMonthDay.some((x) => inMonth(x, d)) && onDay(r, d));
    // A month that has no 31st has none of it, and not its last day.
    return r.byDay.length > 0 ? days.filter((d) => onDay(r, d)) : days.filter((d) => d.day === first.day);
  };
  let days: Temporal.PlainDate[];
  switch (r.every) {
    case 'DAILY': {
      const d = first.add({ days: step });
      const isDay = r.byMonthDay.length === 0 || r.byMonthDay.some((x) => inMonth(x, d));
      days = isMonth(d) && isDay && onDay(r, d) ? [d] : [];
      break;
    }
    case 'WEEKLY': {
      const start = NUMBER.get(r.weekStart) ?? 1;
      const monday = first.subtract({ days: (first.dayOfWeek - start + 7) % 7 }).add({ weeks: step });
      const isOn = (d: Temporal.PlainDate): boolean =>
        r.byDay.length === 0 ? d.dayOfWeek === first.dayOfWeek : onDay(r, d);
      days = daysFrom(monday, 7).filter((d) => isMonth(d) && isOn(d));
      break;
    }
    case 'MONTHLY':
      days = ofMonth(first.with({ day: 1 }).add({ months: step }));
      break;
    case 'YEARLY': {
      const year = first.with({ month: 1, day: 1 }).add({ years: step });
      const months =
        r.byMonth.length > 0
          ? r.byMonth
          : r.byDay.length > 0 || r.byMonthDay.length > 0
            ? Array.from({ length: 12 }, (_, i) => i + 1)
            : [first.month];
      days = [...months].sort((a, b) => a - b).flatMap((month) => ofMonth(year.with({ month })));
      break;
    }
  }
  if (r.bySetPos.length === 0) return days;
  return days.filter((_, i) => r.bySetPos.includes(i + 1) || r.bySetPos.includes(i - days.length));
}

/** How many periods lie between two days, a few less rather than one too many. */
function periodsTo(r: Rule, first: Temporal.PlainDate, to: Temporal.PlainDate): number {
  if (Temporal.PlainDate.compare(to, first) <= 0) return 0;
  const { days } = first.until(to, { largestUnit: 'day' });
  const long = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[r.every];
  return Math.max(0, Math.floor(days / (long * r.interval)) - 1);
}
export interface Series {
  start: EventTime;
  end: EventTime;
  lasts?: Lasts;
  rule: Rule;
  /** Of the rule itself, left out: the start of each, as `keyOf` writes it. */
  except: ReadonlySet<string>;
  /** Added to the rule. */
  also: readonly EventTime[];
}
export interface Instance {
  /** What tells it from the others: its day, or its instant in UTC, by the rule and not by where it was moved. */
  key: string;
  start: EventTime;
  end: EventTime;
}
const dateOf = (t: EventTime): string => (t.kind === 'timed' ? t.at.slice(0, 10) : t.date);
export const keyOf = (t: EventTime): string => (t.kind === 'timed' ? String(utcOf(t, 'UTC')) : t.date);

/** Whether a start still lies within `UNTIL`, which counts itself in. */
function isWithin(r: Rule, start: EventTime): boolean {
  if (r.until === undefined) return true;
  const day = `${r.until.slice(0, 4)}-${r.until.slice(4, 6)}-${r.until.slice(6, 8)}`;
  if (start.kind === 'all_day' || r.until.length === 8) return dateOf(start) <= day;
  const time = `${day}T${r.until.slice(9, 11)}:${r.until.slice(11, 13)}:${r.until.slice(13, 15)}`;
  return (
    instantOf(start.at, start.timeZone) <= instantOf(time, r.until.endsWith('Z') ? 'UTC' : start.timeZone)
  );
}

/**
 * The instances of a series that touch a range, by the rule alone: what was moved or cancelled is the caller's to apply.
 * `days`: the zone in which a whole day begins. The first event counts, whether the rule names its day or not.
 *
 * One at a time that the clocks skip is an hour later. RFC 5545 says so, and in the same section (3.3.10) that there is none
 * and that it does not count. `isStrict`: that is `NotSaid`, for whoever can ask the service.
 */
export function instancesOf(
  s: Series,
  range: TimeRange,
  days: string,
  { budget = newBudget(), isStrict = false }: { budget?: Budget; isStrict?: boolean } = {},
): Instance[] {
  const { rule, start } = s;
  const first = Temporal.PlainDate.from(dateOf(start));
  const startOn = (d: Temporal.PlainDate): EventTime =>
    start.kind === 'timed'
      ? { ...start, at: `${d.toString()}T${start.at.slice(11)}` }
      : { kind: 'all_day', date: d.toString() };
  const at = (t: EventTime): number => utcOf(t, days);
  const long = at(lasting(s, start)) - at(start);
  const out = new Map<string, Instance>();
  const add = (t: EventTime): void => {
    const [key, begins] = [keyOf(t), at(t)];
    if (s.except.has(key)) return;
    const end = lasting(s, t);
    // One without a length is there at its own moment.
    if (begins < range.end && (at(end) > range.start || begins >= range.start))
      out.set(key, { key, start: t, end });
  };
  // With a count each one before has to be counted; else the look begins shortly before the range.
  const from = Temporal.Instant.fromEpochMilliseconds(range.start - long)
    .toZonedDateTimeISO(start.kind === 'timed' ? start.timeZone : days)
    .toPlainDate()
    .subtract({ days: 1 });
  let made = 1;
  add(start);
  look: for (let n = rule.count === undefined ? periodsTo(rule, first, from) : 0; ; n += 1) {
    if (rule.count !== undefined && made >= rule.count) break;
    spend(budget, COSTS[rule.every]);
    for (const d of daysOf(rule, first, n)) {
      if (Temporal.PlainDate.compare(d, first) <= 0) continue;
      const t = startOn(d);
      if (!isWithin(rule, t) || (rule.count !== undefined && made >= rule.count)) break look;
      if (isStrict && !isThere(t)) throw new NotSaid();
      made += 1;
      add(t);
    }
    const next = nextPeriod(rule, first, n + 1);
    if (next.toZonedDateTime(days).epochMilliseconds > range.end + 2 * 86_400_000) break;
  }
  for (const t of s.also) add(t);
  return [...out.values()].sort((a, b) => at(a.start) - at(b.start));
}
/** Those of these times at which one of the series begins, as `keyOf` writes them. What was taken out of it counts, too. */
export function startsAmong(s: Series, all: readonly EventTime[], budget?: Budget): Set<string> {
  if (all.length === 0) return new Set();
  const [at, wanted] = [all.map((t) => utcOf(t, 'UTC')), new Set(all.map(keyOf))];
  const range = { start: Math.min(...at), end: Math.max(...at) + 1 };
  const there = instancesOf(
    { ...s, except: new Set() },
    range,
    'UTC',
    budget === undefined ? {} : { budget },
  );
  return new Set(there.map((i) => i.key).filter((k) => wanted.has(k)));
}
const YEAR_MS = 366 * 86_400_000;
const MOST_YEARS = 60;
/**
 * How many events a rule makes, and when the last one is over. Null: it has no end, it makes more than `most`, or it goes
 * on for longer than anybody plans, and then it counts as one without an end.
 */
export function countOf(
  rule: Rule,
  start: EventTime,
  end: EventTime,
  most: number,
): { n: number; end: number } | null {
  if (rule.count === undefined && rule.until === undefined) return null;
  if ((rule.count ?? 0) > most) return null;
  const zone = start.kind === 'timed' ? start.timeZone : 'UTC';
  const series: Series = { start, end, rule, except: new Set(), also: [] };
  const begins = utcOf(start, zone);
  const until = rule.until === undefined ? Infinity : utcOf(untilDay(rule.until), zone) + 2 * 86_400_000;
  const keys = new Set<string>();
  const budget = newBudget();
  let last = utcOf(end, zone);
  try {
    for (let year = 0; year < MOST_YEARS; year += 1) {
      const from = begins + year * YEAR_MS;
      for (const i of instancesOf(series, { start: from, end: from + YEAR_MS }, zone, { budget })) {
        keys.add(i.key);
        last = Math.max(last, utcOf(i.end, zone));
      }
      if (keys.size > most) return null;
      if (keys.size === rule.count || from + YEAR_MS > until) return { n: keys.size, end: last };
    }
  } catch (e) {
    if (!(e instanceof TooMuch)) throw e;
  }
  return null;
}
const untilDay = (until: string): EventTime => ({
  ...{ kind: 'all_day', date: `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}` },
});
function nextPeriod(r: Rule, first: Temporal.PlainDate, n: number): Temporal.PlainDate {
  const step = n * r.interval;
  switch (r.every) {
    case 'DAILY':
      return first.add({ days: step });
    case 'WEEKLY':
      return first.subtract({ days: 6 }).add({ weeks: step });
    case 'MONTHLY':
      return first.with({ day: 1 }).add({ months: step });
    case 'YEARLY':
      return first.with({ month: 1, day: 1 }).add({ years: step });
  }
}

/**
 * The rule of a series whose first event moves from one time to another, so that it has as many events as before. Null:
 * nobody can say what becomes of its days, and somebody has to write the rule anew.
 */
export function movedRule(rule: Rule, from: EventTime, to: EventTime): Rule | null {
  const { days } = Temporal.PlainDate.from(dateOf(from)).until(dateOf(to), { largestUnit: 'day' });
  const isPlain = rule.byDay.length === 0 && rule.byMonthDay.length === 0 && rule.byMonth.length === 0;
  const isWeek = rule.every === 'WEEKLY' && rule.byMonth.length === 0;
  if (days !== 0 && ((!isPlain && !isWeek) || rule.bySetPos.length > 0)) return null;
  const shifted = (d: Day): Day => DAYS[((((NUMBER.get(d) ?? 1) - 1 + days) % 7) + 7) % 7] ?? d;
  // Move the boundary too, or a day can fall into a week the series skips.
  const moveWeek = isWeek && rule.interval > 1 && rule.byDay.length > 0;
  return {
    ...rule,
    weekStart: moveWeek ? shifted(rule.weekStart) : rule.weekStart,
    byDay: days === 0 ? rule.byDay : rule.byDay.map((d) => ({ ...d, day: shifted(d.day) })),
    ...(rule.until === undefined ? {} : { until: lastOf(rule.until, days, from, to) }),
  };
}
/** The days of a rule and nothing of where it ends, with those named that it takes from its first event. */
function patternOf(r: Rule, start: EventTime): string {
  const first = Temporal.PlainDate.from(dateOf(start));
  const isPlain = r.byDay.length === 0 && r.byMonthDay.length === 0;
  const byDay = isPlain && r.every === 'WEEKLY' ? [{ day: dayOf(first) }] : r.byDay;
  const byMonthDay = isPlain && r.every === 'MONTHLY' ? [first.day] : r.byMonthDay;
  return JSON.stringify([
    ...[r.every, r.interval, byDay.map((d) => `${'nth' in d ? (d.nth ?? '') : ''}${d.day}`).sort()],
    ...[byMonthDay.toSorted(), r.byMonth.toSorted(), r.bySetPos.toSorted(), r.weekStart],
  ]);
}
/**
 * Refuses another rule for a series of which single days were changed or taken out: nobody can say to which of its new days
 * those belong. Where it goes on or ends, and where all of it moves, says nothing of its days.
 */
export function requireSameDays(d: EventChanges, e: FoundEvent | null): void {
  if (e?.fixedDays !== true || d.recurrence === undefined || d.recurrence === '') return;
  const start = d.start ?? e.start;
  const rule = movedRule(parseRule(e.recurrence ?? ''), e.start, start);
  if (rule === null || patternOf(rule, start) !== patternOf(parseRule(d.recurrence), start))
    throw new XinuError(
      'unsupported',
      'single days of this series were changed, put in or taken out, so how it repeats is changed in the calendar app',
    );
}
/** To the end of the last day, for an end at the old hour would leave out a last event that is later now. */
function lastOf(until: string, days: number, from: EventTime, to: EventTime): string {
  const day = dayAfter(lastDay(until, from), days);
  if (to.kind === 'all_day') return day.replaceAll('-', '');
  const end = Temporal.Instant.fromEpochMilliseconds(midnightOf(dayAfter(day), to.timeZone) - 1000);
  return end.toString({ smallestUnit: 'second' }).replaceAll(/[-:]/g, '');
}

// -- As Microsoft writes it

const GRAPH_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const NTH = ['first', 'second', 'third', 'fourth'] as const;

/** The same rule in the words of Microsoft. What it has no words for is refused before anything is asked. */
export function graphRule(r: Rule, start: EventTime): JsonObject {
  const first = Temporal.PlainDate.from(dateOf(start));
  const daysOfWeek = (r.byDay.length === 0 ? [{ day: dayOf(first) }] : r.byDay).map(
    (d) => GRAPH_DAYS[(NUMBER.get(d.day) ?? 1) - 1] ?? 'monday',
  );
  const [month, monthDay] = [r.byMonth[0] ?? first.month, r.byMonthDay[0] ?? first.day];
  if (r.byMonth.length > 1 || r.byMonthDay.length > 1 || monthDay < -1)
    return notSaid('these days of a month');
  if (r.byMonth.length > 0 && r.every !== 'YEARLY') return notSaid('single months');
  const nth = r.byDay.flatMap((d) => d.nth ?? []);
  const interval = r.interval;
  let pattern: JsonObject;
  if (r.every === 'DAILY' || r.every === 'WEEKLY') {
    if (r.bySetPos.length > 0 || r.byMonthDay.length > 0) return notSaid('counted days of a week');
    const isWeek = r.every === 'WEEKLY' || r.byDay.length > 0;
    if (r.every === 'DAILY' && isWeek && interval !== 1) return notSaid('days of the week in steps');
    pattern = isWeek
      ? {
          ...{ type: 'weekly', interval, daysOfWeek },
          firstDayOfWeek: GRAPH_DAYS[(NUMBER.get(r.weekStart) ?? 1) - 1] ?? 'monday',
        }
      : { type: 'daily', interval };
  } else {
    const isYear = r.every === 'YEARLY';
    if (r.byDay.length > 0) {
      // "The first Monday and the first Tuesday" are two days, and Microsoft would make one of them.
      if (nth.length > 0 && r.byDay.length > 1) return notSaid('several counted days');
      const count = [...nth, ...r.bySetPos];
      const [n] = count;
      const index = n === -1 ? 'last' : NTH[(n ?? 0) - 1];
      if (
        count.length !== 1 ||
        index === undefined ||
        r.byMonthDay.length > 0 ||
        (isYear && r.byMonth.length === 0)
      )
        return notSaid('these days of a month');
      pattern = { type: isYear ? 'relativeYearly' : 'relativeMonthly', interval, daysOfWeek, index };
    } else {
      if (r.bySetPos.length > 0) return notSaid('a counted day of a month');
      if (isYear && r.byMonthDay.length > 0 && r.byMonth.length === 0) return notSaid('a day of every month');
      // Microsoft takes the last day of a month without a 31st, where the rule leaves that month out.
      if (monthDay > 28 && !isYear) return notSaid('a day that not every month has');
      pattern =
        monthDay === -1
          ? {
              ...{ type: isYear ? 'relativeYearly' : 'relativeMonthly', interval, index: 'last' },
              daysOfWeek: [...GRAPH_DAYS],
            }
          : { type: isYear ? 'absoluteYearly' : 'absoluteMonthly', interval, dayOfMonth: monthDay };
    }
    if (isYear) pattern['month'] = month;
  }
  const { until: u } = r;
  return {
    pattern,
    range: {
      startDate: dateOf(start),
      ...(r.count !== undefined
        ? { type: 'numbered', numberOfOccurrences: r.count }
        : u === undefined
          ? { type: 'noEnd' }
          : { type: 'endDate', endDate: lastDay(u, start) }),
      ...(start.kind === 'timed' ? { recurrenceTimeZone: start.timeZone } : {}),
    },
  };
}
/** The last day of the rule on the clock of the event: an end in UTC may fall on the day before or after. */
function lastDay(until: string, start: EventTime): string {
  const day = `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}`;
  if (until.length === 8 || start.kind === 'all_day') return day;
  const wall = `${until.slice(9, 11)}:${until.slice(11, 13)}`;
  const time = start.at.slice(11);
  // The last one begins at the time of the event: an end before that time on its day leaves that day out.
  if (!until.endsWith('Z')) return wall >= time ? day : dayAfter(day, -1);
  // The clocks may show that time twice on that day, so the moments are compared and not what a clock shows.
  const end = Date.parse(`${day}T${wall}:${until.slice(13, 15) || '00'}Z`);
  const last = dayIn(end, start.timeZone);
  return instantOf(`${last}T${time}`, start.timeZone) <= end ? last : dayAfter(last, -1);
}

/** What Microsoft wrote, as a rule. Null: words that nobody here knows. */
export function ruleOfGraph(v: JsonObject): Rule | null {
  const rule = ruleSaid(v);
  try {
    // A number that is none, or a day that no month has, makes no rule.
    return rule === null ? null : parseRule(ruleText(rule));
  } catch {
    return null;
  }
}
function ruleSaid(v: JsonObject): Rule | null {
  const [p, range] = [v['pattern'] as JsonObject | undefined, v['range'] as JsonObject | undefined];
  if (typeof p !== 'object' || typeof range !== 'object') return null;
  const days = (Array.isArray(p['daysOfWeek']) ? p['daysOfWeek'] : []).flatMap((d) => {
    const n = GRAPH_DAYS.findIndex((x) => x === d);
    return DAYS[n] === undefined ? [] : [DAYS[n]];
  });
  const index = p['index'] === 'last' ? -1 : NTH.findIndex((x) => x === (p['index'] ?? 'first')) + 1;
  const base = {
    ...{ interval: Number(p['interval'] ?? 1), byDay: [], byMonthDay: [], byMonth: [], bySetPos: [] },
    weekStart: DAYS[GRAPH_DAYS.findIndex((x) => x === p['firstDayOfWeek'])] ?? 'MO',
    ...(range['type'] === 'numbered' ? { count: Number(range['numberOfOccurrences']) } : {}),
    ...(range['type'] === 'endDate' && typeof range['endDate'] === 'string'
      ? { until: range['endDate'].replaceAll('-', '') }
      : {}),
  } as const;
  const [monthDay, month] = [Number(p['dayOfMonth']), Number(p['month'])];
  // Several days with a number mean the nth of all of them together: the first weekday of a month.
  const counted =
    days.length > 1
      ? { byDay: days.map((day) => ({ day })), bySetPos: [index] }
      : { byDay: days.map((day) => ({ day, nth: index })) };
  switch (textIn(p, 'type')) {
    case 'daily':
      return { ...base, every: 'DAILY' };
    case 'weekly':
      return { ...base, every: 'WEEKLY', byDay: days.map((day) => ({ day })) };
    case 'absoluteMonthly':
      return { ...base, every: 'MONTHLY', byMonthDay: [monthDay] };
    case 'relativeMonthly':
      return { ...base, ...counted, every: 'MONTHLY' };
    case 'absoluteYearly':
      return { ...base, every: 'YEARLY', byMonth: [month], byMonthDay: [monthDay] };
    case 'relativeYearly':
      return { ...base, ...counted, every: 'YEARLY', byMonth: [month] };
    default:
      return null;
  }
}
