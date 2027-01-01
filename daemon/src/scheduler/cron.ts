import { XinuError } from '../errors.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Far enough for the 29th of February over a century that has none. */
const LONGEST_SEARCH = 366 * 9;
/** Two days that lie no further apart than this are found one after the other, in whatever zone the search goes on. */
const FARTHEST_DAYS = LONGEST_SEARCH - 4;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * How the hours count. `fixed`: times on the clock, each once a day. `steps`: the same, but bound to no place, so that a
 * journey starts it anew. `hourly`: every real hour, also the one that a change of the clocks repeats.
 */
type Hours = 'fixed' | 'steps' | 'hourly';
interface Cron {
  minutes: readonly number[];
  hours: readonly number[];
  days: ReadonlySet<number>;
  /** Days of `30L`: the 30th, or the last of a month that is shorter. */
  atLatest: ReadonlySet<number>;
  months: ReadonlySet<number>;
  /** 0 is Sunday. */
  weekdays: ReadonlySet<number>;
  /** With both the day and the weekday given, either is enough, as in every cron. */
  either: boolean;
  kind: Hours;
}
/** What five fields cannot say. All of it counts at once, beside them. */
export interface CronMore {
  /** Of the days of a month that the fields name, only these: 1 is the first, -1 the last. */
  nth?: number[];
  /** Only every n-th day, week, month or year. The one that holds the date `from`, `2027-01-19`, is the first. */
  step?: Step;
  /** Days on which it does not come: `2027-01-22`, or the first and the last of several, `2027-01-18/2027-01-24`. */
  except?: string[];
  /**
   * The first and the last day on which it comes, `2027-01-20`, or the very time of that day, `2027-01-20T12:00`. By the clock
   * on the wall, so that between them lie the same times wherever its owner is, and each of them comes once at most.
   */
  first?: string;
  last?: string;
  /** Hours at which it comes too, on the same days. Of what its job is asked for (`timesOf`), and never of a file. */
  also?: readonly number[];
}
export interface Step {
  n: number;
  of: StepOf;
  from: string;
}
export const STEPS = ['day', 'week', 'month', 'year'] as const;
export type StepOf = (typeof STEPS)[number];
export interface Due {
  at: number;
  /** What a clock on the wall was asked for, as `2027-03-14T02:30`; the clocks may have skipped it. */
  wall: string;
}

const wrong = (what: string): never => {
  throw new XinuError('invalid_argument', `the schedule is not a cron expression of five fields: ${what}`, {
    field: 'trigger.expr',
  });
};

function numberOf(text: string, names: readonly string[], base: number): number {
  const named = names.indexOf(text.toLowerCase());
  if (named >= 0) return named + base;
  return /^\d{1,2}$/.test(text) ? Number(text) : wrong(`"${text}"`);
}

function field(
  text: string,
  [low, high]: readonly [number, number],
  names: readonly string[] = [],
): number[] {
  const found = new Set<number>();
  for (const part of text.split(',')) {
    const [span = '', step, ...more] = part.split('/');
    if (more.length > 0 || (step !== undefined && !/^[1-9]\d?$/.test(step))) return wrong(`"${part}"`);
    const [a = '', b, ...rest] = span.split('-');
    if (rest.length > 0) return wrong(`"${part}"`);
    const from = span === '*' ? low : numberOf(a, names, low === 1 ? 1 : 0);
    const last = b === undefined ? (step === undefined ? from : high) : numberOf(b, names, low === 1 ? 1 : 0);
    const to = span === '*' ? high : last;
    if (from < low || to > high || from > to) return wrong(`"${part}"`);
    for (let n = from; n <= to; n += Number(step ?? 1)) found.add(n);
  }
  return [...found].sort((x, y) => x - y);
}

const read = new Map<string, Cron>();
const MOST_READ = 500;

export function parseCron(expr: string): Cron {
  const known = read.get(expr);
  if (known !== undefined) return known;
  const parts = expr.trim().split(/\s+/);
  const [minute = '', hour = '', day = '', month = '', weekday = ''] = parts;
  if (parts.length !== 5) return wrong(`it has ${parts.length}`);
  const hours = field(hour, [0, 23]);
  const [latest, plain] = [[] as number[], [] as string[]];
  for (const part of day.split(',')) {
    const n = /^(\d{1,2})?[lL]$/.exec(part);
    if (n === null) plain.push(part);
    else latest.push(...field(n[1] ?? '31', [1, 31]));
  }
  const cron: Cron = {
    ...{ minutes: field(minute, [0, 59]), hours },
    days: new Set(plain.length === 0 ? [] : field(plain.join(','), [1, 31])),
    atLatest: new Set(latest),
    months: new Set(field(month, [1, 12], MONTHS)),
    weekdays: new Set(field(weekday, [0, 7], WEEKDAYS).map((d) => d % 7)),
    either: !day.startsWith('*') && !weekday.startsWith('*'),
    kind: hours.length === 24 ? 'hourly' : hour.includes('/') ? 'steps' : 'fixed',
  };
  if (read.size >= MOST_READ) read.clear();
  read.set(expr, cron);
  return cron;
}
export const hasFixedHours = (expr: string): boolean => parseCron(expr).kind === 'fixed';

function isOn(c: Cron, date: Temporal.PlainDate): boolean {
  if (!c.months.has(date.month)) return false;
  const last = date.day === date.daysInMonth;
  const day = c.days.has(date.day) || [...c.atLatest].some((n) => n === date.day || (last && n > date.day));
  const weekday = c.weekdays.has(date.dayOfWeek % 7);
  return c.either ? day || weekday : day && weekday;
}

/** The whole days, weeks, months or years between two dates, by the calendar: a week begins on its Monday. */
function apart(of: StepOf, a: Temporal.PlainDate, b: Temporal.PlainDate): number {
  if (of === 'year') return b.year - a.year;
  if (of === 'month') return (b.year - a.year) * 12 + b.month - a.month;
  const [from, to] = of === 'day' ? [a, b] : [a, b].map((d) => d.subtract({ days: d.dayOfWeek - 1 }));
  return from === undefined || to === undefined ? 0 : from.until(to).days;
}
function isInStep(date: Temporal.PlainDate, { n, of, from }: Step): boolean {
  const start = Temporal.PlainDate.from(from);
  if (Temporal.PlainDate.compare(date, start) < 0) return false;
  return apart(of, start, date) % (of === 'week' ? 7 * n : n) === 0;
}
function isNth(c: Cron, date: Temporal.PlainDate, nth: readonly number[]): boolean {
  const days = Array.from({ length: date.daysInMonth }, (_, i) => i + 1).filter((day) =>
    isOn(c, date.with({ day })),
  );
  const i = days.indexOf(date.day);
  return nth.includes(i + 1) || nth.includes(i - days.length);
}
/** Whether a day, `2027-01-22`, lies in one that is left out. */
export function isLeftOut(day: string, except: readonly string[]): boolean {
  return except.some((x) => {
    const [from = '', to = from] = x.split('/');
    return from <= day && day <= to;
  });
}
function comesOn(c: Cron, date: Temporal.PlainDate, { nth, step, except }: CronMore): boolean {
  return (
    isOn(c, date) &&
    (step === undefined || isInStep(date, step)) &&
    (nth === undefined || isNth(c, date, nth)) &&
    (except === undefined || !isLeftOut(date.toString(), except))
  );
}

const two = (n: number): string => String(n).padStart(2, '0');
const wallOf = (date: Temporal.PlainDate, hour: number, minute: number): string =>
  `${date.toString()}T${two(hour)}:${two(minute)}`;

/**
 * When a clock in that zone shows this time. A time that the clocks skip: the first minute after the gap. One that they
 * repeat: the first of the two. For an `hourly` schedule a whole hour that is skipped has no firing, and one that is
 * repeated has two.
 */
function instants(wall: string, zone: string, kind: Hours): number[] {
  const plain = Temporal.PlainDateTime.from(wall);
  const [early, late] = (['earlier', 'later'] as const).map((disambiguation) =>
    plain.toZonedDateTime(zone, { disambiguation }),
  );
  if (early === undefined || late === undefined) return [];
  const apart = late.epochMilliseconds - early.epochMilliseconds;
  if (apart === 0) return [early.epochMilliseconds];
  const wholeHour = kind === 'hourly' && apart >= HOUR;
  if (early.toPlainDateTime().equals(plain))
    return wholeHour ? [early.epochMilliseconds, late.epochMilliseconds] : [early.epochMilliseconds];
  const after = early.getTimeZoneTransition('next')?.epochMilliseconds;
  return wholeHour || after === undefined ? [] : [after];
}

/** Whether a time on the clock lies between the first and the last one. */
const isWithin = (wall: string, { first, last }: CronMore): boolean =>
  (first === undefined || wall.slice(0, first.length) >= first) &&
  (last === undefined || wall.slice(0, last.length) <= last);

function* onDate(c: Cron, date: Temporal.PlainDate, zone: string, more: CronMore = {}): Generator<Due> {
  const start = date.toZonedDateTime(zone);
  const from = start.epochMilliseconds;
  const plain =
    date.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds - from === DAY &&
    start.hour === 0 &&
    start.minute === 0;
  const found: Due[] = [];
  for (const hour of c.hours)
    for (const minute of c.minutes) {
      const wall = wallOf(date, hour, minute);
      if (!isWithin(wall, more)) continue;
      if (plain) yield { wall, at: from + hour * HOUR + minute * MINUTE };
      else for (const at of instants(wall, zone, c.kind)) found.push({ wall, at });
    }
  // Two times that one gap swallows are one firing.
  found.sort((a, b) => a.at - b.at || (a.wall < b.wall ? -1 : 1));
  for (const [i, due] of found.entries()) if (due.at !== found[i - 1]?.at) yield due;
}

/** Every firing after `after`, in one go. It ends for a schedule that never comes, such as the 31st of February. */
export function* cronAfter(expr: string, zone: string, after: number, more: CronMore = {}): Generator<Due> {
  const c = withHours(parseCron(expr), more.also);
  let last = after;
  const end = more.last === undefined ? null : Temporal.PlainDate.from(more.last.slice(0, 10));
  let date = Temporal.Instant.fromEpochMilliseconds(after).toZonedDateTimeISO(zone).toPlainDate();
  // A zone that leaves out a whole day moves that day's times to the next.
  date = date.subtract({ days: 1 });
  for (let without = 0; without < LONGEST_SEARCH; without++, date = date.add({ days: 1 })) {
    if (end !== null && Temporal.PlainDate.compare(date, end) > 0) return;
    if (!comesOn(c, date, more)) continue;
    for (const due of onDate(c, date, zone, more)) {
      if (due.at <= last) continue;
      last = due.at;
      without = 0;
      yield due;
    }
  }
}
const withHours = (c: Cron, also: readonly number[] = []): Cron =>
  also.every((h) => c.hours.includes(h))
    ? c
    : { ...c, hours: [...new Set([...c.hours, ...also])].sort((a, b) => a - b) };

/** The last day, `2027-01-19`, on which it was to come at this hour and that hour has come. Null: not for a year. */
export function lastDayAt(
  expr: string,
  zone: string,
  hour: number,
  now: number,
  more: CronMore = {},
): string | null {
  const c: Cron = { ...parseCron(expr), hours: [hour], kind: 'fixed' };
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate();
  for (let back = 0; back <= 366; back++) {
    const date = today.subtract({ days: back });
    if (!comesOn(c, date, more)) continue;
    const [first] = onDate(c, date, zone);
    if (first !== undefined && first.at <= now) return date.toString();
  }
  return null;
}
export function nextCron(expr: string, zone: string, after: number, more: CronMore = {}): Due | null {
  const [first] = cronAfter(expr, zone, after, more);
  return first ?? null;
}

const YEARS_AHEAD = 100;
/**
 * Whether the clock would lose sight of it within a hundred years: after one of its days the next lies further ahead than the
 * search goes, so it would stop and nobody would be told. `today`: where a rule without steps is looked at from.
 */
export function isSparse(expr: string, { nth, step }: CronMore, today: string): boolean {
  const c = parseCron(expr);
  const more = { ...(nth === undefined ? {} : { nth }), ...(step === undefined ? {} : { step }) };
  const byMonths = step?.of === 'month' || step?.of === 'year' ? step : undefined;
  // In each month of the year some day comes, and 99 weeks are soon over.
  if (byMonths === undefined && c.months.size === 12) return false;
  const start = Temporal.PlainDate.from(step?.from ?? today);
  const end = start.add({ years: YEARS_AHEAD });
  let before: Temporal.PlainDate | null = null;
  const isFar = (day: Temporal.PlainDate): boolean =>
    before !== null && before.until(day).days > FARTHEST_DAYS;
  for (
    let month = start.with({ day: 1 });
    Temporal.PlainDate.compare(month, end) < 0;
    month = month.add({ months: 1 })
  ) {
    if (!c.months.has(month.month)) continue;
    if (byMonths !== undefined && apart(byMonths.of, start, month) % byMonths.n !== 0) continue;
    for (let day = month; day.month === month.month; day = day.add({ days: 1 })) {
      if (!comesOn(c, day, more)) continue;
      if (isFar(day)) return true;
      before = day;
    }
  }
  return isFar(end);
}

/** When that time on the clock comes in this zone, for a firing that has waited while its owner travelled. */
export const wallAt = (wall: string, zone: string): number =>
  instants(wall, zone, 'fixed')[0] ??
  Temporal.PlainDateTime.from(wall).toZonedDateTime(zone).epochMilliseconds;

/** When the last day of a rule is over in this zone, or the minute of its last time. */
export const lastMoment = (last: string, zone: string): number =>
  last.length > 10
    ? wallAt(last, zone) + MINUTE
    : Temporal.PlainDate.from(last).add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;

/** The shortest time between two firings, on clocks that never change. Infinity for one that fires once at most. */
export function closest(expr: string, more: CronMore = {}): number {
  const c = parseCron(expr);
  const times = c.hours.flatMap((h) => c.minutes.map((m) => h * HOUR + m * MINUTE));
  const [first = 0, last = 0] = [times[0], times.at(-1)];
  let least = Infinity;
  for (const [i, t] of times.entries()) if (i > 0) least = Math.min(least, t - (times[i - 1] ?? 0));
  let before: number | null = null;
  // Four years hold each way in which the days of the month and of the week can meet a leap day.
  daysOf(c, more, (day) => {
    if (before !== null) least = Math.min(least, (day - before) * DAY + first - last);
    before = day;
  });
  return least;
}

/** How often it fires in a month, taken over years and rounded up. */
export function perMonth(expr: string, more: CronMore = {}): number {
  const c = parseCron(expr);
  let days = 0;
  daysOf(c, more, () => days++);
  return Math.ceil((days * c.hours.length * c.minutes.length) / 48);
}
const FOUR_YEARS = 1461;
/** Days that are left out count: they are soon over, and nothing here may say too little. */
function daysOf(c: Cron, { nth, step }: CronMore, on: (day: number) => void): void {
  const start = Temporal.PlainDate.from(step?.from ?? '2027-01-01');
  const more = { ...(nth === undefined ? {} : { nth }), ...(step === undefined ? {} : { step }) };
  for (let n = 0; n < FOUR_YEARS; n++) if (comesOn(c, start.add({ days: n }), more)) on(n);
}
