import { XinuError } from '../errors.ts';
import { MOST_EXCEPT, type TimeTrigger, requireZone } from './automation.ts';
import {
  type CronMore,
  type Due,
  type StepOf,
  cronAfter,
  hasFixedHours,
  isSparse,
  nextCron,
  parseCron,
  wallAt,
} from './cron.ts';

/** When a reminder is due, as the app or a bot says it. */
export interface WhenAsked {
  /** A local date and time, or with `every` the time alone. One that ends in `Z` or an offset names an instant. */
  at?: string;
  /** `day`, `weekday`, `week`, `month`, `year`, a cron expression or a recurrence rule. */
  every?: string;
  /** An IANA zone; the owner's by default. */
  tz?: string;
  /** The last day, or a time on it. */
  until?: string;
  /** Days on which something that repeats does not come: `2027-01-22`, or `2027-01-18/2027-01-24`. */
  except?: readonly string[];
}
export interface When {
  trigger: TimeTrigger;
  /** The first time may lie further ahead than the rule alone says. */
  from?: number;
  expiresAt?: number;
  /** The zone that was named for a single time; the trigger holds only the instant. */
  zone?: string;
}

const DAY_MS = 24 * 60 * 60_000;
const WORDS = ['day', 'weekday', 'week', 'month', 'year'] as const;
type Word = (typeof WORDS)[number];

const wrong = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const notBuilt = (what: string): never => {
  throw new XinuError('unsupported', `${what} cannot be kept yet`, { reason: 'not_built' });
};

const HAS_ZONE = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
/** To the minute, which is all that a clock on the wall is asked for. */
const wallOf = (d: Temporal.PlainDateTime): string => d.toString({ smallestUnit: 'minute' });

function plain(text: string, field: string): Temporal.PlainDateTime {
  try {
    return Temporal.PlainDateTime.from(text.trim().replace(' ', 'T'));
  } catch {
    return wrong(`"${text}" is no date and time such as 2027-01-19T09:00`, field);
  }
}
/** What `10m`, `1h` or `2d` from now is, else null. */
export function distance(text: string): number | null {
  const [, n, unit = ''] = /^(\d{1,3}) ?(m|h|d)$/.exec(text.trim()) ?? [];
  return n === undefined ? null : Number(n) * ({ m: 60_000, h: 60 * 60_000, d: DAY_MS }[unit] ?? 0);
}

/** Reads it for an owner in this zone. What it may not mean is refused with the field and an example. */
export function whenOf(asked: WhenAsked, owner: string, now: number): When {
  const { every, tz = 'owner', until, except = [] } = asked;
  requireZone(tz);
  const zone = tz === 'owner' ? owner : tz;
  if (every === undefined) {
    if (until !== undefined) wrong('only something that repeats has an end', 'until');
    if (except.length > 0) wrong('only something that repeats leaves days out', 'except');
    return { trigger: onceOf(asked.at, tz, zone, now), ...(tz === 'owner' ? {} : { zone }) };
  }
  const { expr, from, nth, each, last, count } = cronOf(every.trim(), asked.at?.trim(), zone);
  parseCron(expr);
  const named = nth === undefined ? {} : { nth };
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
  const days = daysOf(except, today);
  const more: CronMore = {
    ...named,
    ...(each === undefined ? {} : { step: { ...each, from: firstOn(expr, zone, from ?? now, named) } }),
  };
  // Also where it ends sooner: what a rule can do does not hang on its end.
  if (isSparse(expr, more, today.toPlainDate().toString()))
    notBuilt('a rule with so many years between two times');
  const trigger: TimeTrigger = {
    ...{
      kind: 'cron',
      expr,
      tz,
      ...more,
      ...(count === undefined ? {} : countedTo(count, nextCron(expr, zone, from ?? now, more), expr, more)),
    },
    ...(days.length === 0 ? {} : { except: days }),
  };
  const end = until ?? last;
  return {
    ...{ trigger, ...(from === undefined ? {} : { from }) },
    ...(end === undefined ? {} : { expiresAt: endOf(end, zone) }),
  };
}
/**
 * The first and the last of so many times. They are counted on a clock that never changes, as where the owner will be by then
 * is not known: two times that the change to summer time makes one here are two elsewhere. So it never comes more often than
 * that. A day stands for all of its times, so that it can be given another hour. A day that is left out counts as one of them,
 * as the standard has it.
 */
function countedTo(
  count: number,
  start: Due | null,
  expr: string,
  more: CronMore,
): Pick<CronMore, 'first' | 'last'> {
  if (!hasFixedHours(expr)) return notBuilt('COUNT with every hour of a day');
  if (start === null) return wrong('that time never comes', 'every');
  const day = start.wall.slice(0, 10);
  const walls = (from: string): Generator<Due> => cronAfter(expr, 'UTC', wallAt(from, 'UTC') - 1, more);
  const [earliest] = walls(`${day}T00:00`);
  let n = 0;
  let last = '';
  let next: string | null = null;
  for (const { wall } of walls(start.wall)) {
    if (n === count) {
      next = wall;
      break;
    }
    n += 1;
    last = wall;
  }
  if (n < count) return notBuilt(`COUNT=${count} with so many years between two times`);
  return {
    first: earliest?.wall === start.wall ? day : start.wall,
    last: next?.slice(0, 10) === last.slice(0, 10) ? last : last.slice(0, 10),
  };
}
/** The day of the first time, from which every second or third one is counted. */
function firstOn(expr: string, zone: string, after: number, more: CronMore): string {
  const first = nextCron(expr, zone, after, more);
  return first === null ? wrong('that time never comes', 'every') : first.wall.slice(0, 10);
}
/** Those that are still ahead, each once. */
function daysOf(except: readonly string[], today: Temporal.ZonedDateTime): string[] {
  const now = today.toPlainDate().toString();
  const all = [...new Set(except.map((x) => x.trim()))].sort();
  if (all.length > MOST_EXCEPT) wrong(`at most ${MOST_EXCEPT} days can be left out`, 'except');
  for (const x of all) {
    const [from = '', to = from, ...more] = x.split('/');
    if (more.length > 0 || ![from, to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) || from > to)
      wrong(`"${x}" is no day such as 2027-01-22, and no first and last day`, 'except');
    for (const d of [from, to]) plain(d, 'except');
  }
  return all.filter((x) => (x.split('/').at(-1) ?? '') >= now);
}

/** A local date and time of a form as an instant. */
export const instantOf = (text: string, zone: string, field: string): number =>
  wallAt(wallOf(plain(text, field)), zone);

function endOf(until: string, zone: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until.trim())) return wallAt(wallOf(plain(until, 'until')), zone) + 60_000;
  const day = plain(`${until.trim()}T00:00`, 'until').toPlainDate();
  // The last day counts whole.
  return day.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
}

function onceOf(at: string | undefined, tz: string, zone: string, now: number): TimeTrigger {
  if (at === undefined) return wrong('say when: a date and time, or how often', 'at');
  const passed = (): never => wrong('that time is over', 'at');
  const away = distance(at);
  if (away !== null) return { kind: 'once', at: now + away };
  if (HAS_ZONE.test(at.trim())) {
    try {
      const due = Temporal.Instant.from(at.trim().replace(' ', 'T')).epochMilliseconds;
      return due > now ? { kind: 'once', at: due } : passed();
    } catch (e) {
      if (e instanceof XinuError) throw e;
      return wrong(`"${at}" is no date and time such as 2027-01-19T09:00`, 'at');
    }
  }
  if (TIME.test(at.trim()) || /^\d{4}-\d{2}-\d{2}$/.test(at.trim()))
    return wrong('give the day and the time, such as 2027-01-19T09:00', 'at');
  const wall = wallOf(plain(at, 'at'));
  const due = wallAt(wall, zone);
  if (due <= now) return passed();
  // "At nine" is nine where the owner is by then, unless a zone was named (rule 51).
  return { kind: 'once', at: due, ...(tz === 'owner' ? { wall } : {}) };
}

/** What a rule comes to for the clock. */
interface Ruled extends Pick<CronMore, 'nth'> {
  expr: string;
  /** Not before this moment. */
  from?: number;
  /** Only every n-th of them. */
  each?: { n: number; of: StepOf };
  /** The last day, as the rule itself says it. */
  last?: string;
  /** So often in all, as the rule itself says it. */
  count?: number;
}
function cronOf(every: string, at: string | undefined, zone: string): Ruled {
  const rule = /^(?:RRULE:)?((?:[A-Z]+=[^;]+;?)+)$/i.exec(every)?.[1];
  if (rule !== undefined) return ruleOf(rule.toUpperCase(), at, zone);
  if (!WORDS.includes(every as Word)) {
    if (at !== undefined) wrong('a cron expression says the time itself', 'at');
    return { expr: every };
  }
  const { hour, minute, day } = timeOf(at);
  const time = `${minute} ${hour}`;
  const from = day === null ? {} : { from: wallAt(wallOf(day), zone) - 1 };
  if (every === 'day') return { expr: `${time} * * *`, ...from };
  if (every === 'weekday') return { expr: `${time} * * 1-5`, ...from };
  if (day === null) return wrong(`with "${every}" give the first day too, such as 2027-01-19T09:00`, 'at');
  if (every === 'week') return { expr: `${time} * * ${day.dayOfWeek % 7}`, ...from };
  return { expr: `${time} ${dayInMonth(day.day)} ${every === 'year' ? day.month : '*'} *`, ...from };
}
/** A month that has no such day has it on its last. */
const dayInMonth = (n: number): string => (n > 28 ? `${n}L` : String(n));

function timeOf(at: string | undefined): {
  hour: number;
  minute: number;
  day: Temporal.PlainDateTime | null;
} {
  if (at === undefined) return wrong('say at what time, such as 09:00', 'at');
  const time = TIME.exec(at);
  if (time !== null) return { hour: Number(time[1]), minute: Number(time[2]), day: null };
  if (HAS_ZONE.test(at)) return wrong('what repeats has a time on the clock: name a zone with tz', 'at');
  const day = plain(at, 'at');
  return { hour: day.hour, minute: day.minute, day };
}

const DAYS: Readonly<Record<string, number>> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const UNITS: Readonly<Record<string, StepOf>> = {
  ...{ DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' },
};
/** The recurrence rules of the calendar standard, as far as a clock with fixed hours can keep them. */
function ruleOf(rule: string, at: string | undefined, zone: string): Ruled {
  const parts = new Map(
    rule
      .split(';')
      .filter((x) => x !== '')
      .map((x) => x.split('=', 2) as [string, string]),
  );
  const take = (name: string): string | undefined => {
    const v = parts.get(name);
    parts.delete(name);
    return v;
  };
  const [freq = '', interval = '1', until] = ['FREQ', 'INTERVAL', 'UNTIL'].map(take);
  const [byHour, byMinute = '0'] = ['BYHOUR', 'BYMINUTE'].map(take);
  const by = {
    ...{ day: take('BYDAY'), monthDay: take('BYMONTHDAY'), month: take('BYMONTH'), pos: take('BYSETPOS') },
  };
  const [weekStart = 'MO', counted] = ['WKST', 'COUNT'].map(take);
  const [left] = parts.keys();
  if (left !== undefined) return notBuilt(left);
  const of = UNITS[freq] ?? notBuilt(`FREQ=${freq}`);
  if (!/^[1-9]\d?$/.test(interval)) return notBuilt(`INTERVAL=${interval}`);
  if (!WEEK.includes(weekStart)) return wrong(`WKST=${weekStart} is no day such as MO`, 'every');
  if (of === 'week' && interval !== '1') requireSameWeeks(weekStart, by.day);
  const count = counted === undefined ? undefined : timesIn(counted);
  if (count !== undefined && until !== undefined)
    return wrong('a rule has COUNT or UNTIL, not both', 'every');
  const { hour, minute, day } =
    byHour === undefined ? timeOf(at) : { hour: byHour, minute: byMinute, day: null };
  const { fields, nth } = daysIn(of, by, day);
  return {
    ...{ expr: `${minute} ${hour} ${fields}`, ...(nth === undefined ? {} : { nth }) },
    ...(day === null ? {} : { from: wallAt(wallOf(day), zone) - 1 }),
    ...(interval === '1' ? {} : { each: { n: Number(interval), of } }),
    ...(until === undefined ? {} : { last: lastDay(until, zone) }),
    ...(count === undefined ? {} : { count }),
  };
}
/** More than one for each day of a year has no use here, and each of them is gone through. */
const MOST_TIMES = 366;
function timesIn(count: string): number {
  if (!/^[1-9]\d*$/.test(count)) return wrong(`COUNT=${count} is no number of times`, 'every');
  return Number(count) <= MOST_TIMES ? Number(count) : notBuilt(`COUNT=${count}`);
}
const WEEK = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
/**
 * A week begins on its Monday here. Calendars write other first days into every rule, and where all the named days lie on one
 * side of that day, every second week is the same one either way.
 */
function requireSameWeeks(weekStart: string, days = ''): void {
  const first = WEEK.indexOf(weekStart);
  const isBefore = days.split(',').map((d) => WEEK.indexOf(d) < first);
  if (isBefore.includes(true) && isBefore.includes(false))
    return notBuilt(`every few weeks that begin on ${weekStart}, with days on both sides of it,`);
}
/** `20270301T225959Z`, `20270301T235959` or `20270301`: the day that it is there. */
function lastDay(until: string, zone: string): string {
  const [, y, m, d, time, utc] = /^(\d{4})(\d\d)(\d\d)(T\d{6})?(Z)?$/.exec(until) ?? [];
  if (y === undefined) return wrong(`UNTIL=${until} is no day`, 'every');
  if (time === undefined || utc === undefined) return `${y}-${m}-${d}`;
  const [, hh, mm, ss] = /^T(\d\d)(\d\d)(\d\d)$/.exec(time) ?? [];
  const at = `${plain(`${y}-${m}-${d}T${hh}:${mm}:${ss}`, 'every').toString()}Z`;
  return Temporal.Instant.from(at).toZonedDateTimeISO(zone).toPlainDate().toString();
}

interface By {
  day: string | undefined;
  monthDay: string | undefined;
  month: string | undefined;
  pos: string | undefined;
}
/** The three fields that name the days, and which of them count in each month. */
function daysIn(
  of: StepOf,
  by: By,
  first: Temporal.PlainDateTime | null,
): { fields: string; nth?: number[] } {
  const named = (by.day ?? '').split(',').map((d) => /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d));
  const weekdays = (): string =>
    named.map((n) => DAYS[n?.[2] ?? ''] ?? notBuilt(`BYDAY=${by.day ?? ''}`)).join(',');
  const counted = named.flatMap((n) => (n?.[1] === undefined ? [] : [Number(n[1])]));
  const month = by.month ?? (of === 'year' ? first?.month : undefined) ?? '*';
  if (!/^(?:\*|\d{1,2}(?:,\d{1,2})*)$/.test(String(month))) return notBuilt(`BYMONTH=${String(month)}`);
  const isByMonth = of === 'month' || of === 'year';
  if (!isByMonth && (counted.length > 0 || by.pos !== undefined || by.monthDay !== undefined))
    return notBuilt('counting the days of a month in a rule for days or weeks');
  if (of === 'day') return { fields: `* ${month} ${by.day === undefined ? '*' : weekdays()}` };
  if (of === 'week') {
    if (by.day !== undefined) return { fields: `* ${month} ${weekdays()}` };
    if (first === null) return wrong('say on which day of the week', 'every');
    return { fields: `* ${month} ${first.dayOfWeek % 7}` };
  }
  if (of === 'year' && month === '*') return wrong('say in which month', 'every');
  if (by.day !== undefined) {
    // "Friday the 13th": five fields would take either of the two.
    if (by.monthDay !== undefined) return notBuilt('a weekday on a certain day of the month');
    return { fields: `* ${month} ${weekdays()}`, ...nthOf(counted, named, by.pos) };
  }
  if (by.pos !== undefined) return notBuilt('BYSETPOS');
  const days = by.monthDay ?? first?.day;
  if (days === undefined) return wrong('say on which day of the month', 'every');
  const all = String(days).split(',');
  // "The last but one": the days of a month counted from its end. The last alone is a field of its own.
  if (all.some((n) => /^-[2-5]$/.test(n))) {
    if (all.length > 5 || !all.every((n) => /^(?:-[1-5]|[1-9]|1\d|2[0-8])$/.test(n)))
      return notBuilt(`BYMONTHDAY=${String(days)}`);
    return { fields: `* ${month} *`, nth: all.map(Number) };
  }
  const each = all.map((n) =>
    n === '-1' ? 'L' : /^\d{1,2}$/.test(n) ? dayInMonth(Number(n)) : notBuilt(`the day ${n}`),
  );
  return { fields: `${each.join(',')} ${month} *` };
}
/** `2TU` and `TU` with BYSETPOS=2 are the same. Different counts for different weekdays are not kept. */
function nthOf(
  counted: readonly number[],
  named: readonly (RegExpExecArray | null)[],
  pos: string | undefined,
): { nth?: number[] } {
  if (counted.length === 0) {
    if (pos === undefined) return {};
    const nth = pos.split(',').map(Number);
    return nth.every((n) => Number.isInteger(n) && n !== 0 && n >= -5 && n <= 31)
      ? { nth }
      : notBuilt(`BYSETPOS=${pos}`);
  }
  const isOneDay = new Set(named.map((n) => n?.[2])).size === 1;
  if (pos !== undefined || counted.length < named.length || !isOneDay || counted.includes(0))
    return notBuilt('different weekdays, each counted by itself,');
  return { nth: [...new Set(counted)] };
}

/** Until when a reminder is put off: `10m`, `1h`, `tomorrow` at nine, or a local date and time. */
export function snoozeUntil(until: string, owner: string, now: number): number {
  if (until.trim() === 'tomorrow') {
    const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(owner).toPlainDate();
    return wallAt(`${today.add({ days: 1 }).toString()}T09:00`, owner);
  }
  const t = onceOf(until, 'owner', owner, now);
  return t.kind === 'once' ? t.at : now;
}
