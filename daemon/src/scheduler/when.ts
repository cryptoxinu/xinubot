import { XinuError } from '../errors.ts';
import { type TimeTrigger, requireZone } from './automation.ts';
import { parseCron, wallAt } from './cron.ts';

/** When a reminder is due, as the app or a bot says it. */
export interface WhenAsked {
  /** A local date and time, or with `every` the time alone. One that ends in `Z` or an offset names an instant. */
  at?: string;
  /** `day`, `weekday`, `week`, `month`, a cron expression or a recurrence rule. */
  every?: string;
  /** An IANA zone; the owner's by default. */
  tz?: string;
  /** The last day, or a time on it. */
  until?: string;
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
const WORDS = ['day', 'weekday', 'week', 'month'] as const;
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
function distance(text: string): number | null {
  const [, n, unit = ''] = /^(\d{1,3}) ?(m|h|d)$/.exec(text.trim()) ?? [];
  return n === undefined ? null : Number(n) * ({ m: 60_000, h: 60 * 60_000, d: DAY_MS }[unit] ?? 0);
}

/** Reads it for an owner in this zone. What it may not mean is refused with the field and an example. */
export function whenOf(asked: WhenAsked, owner: string, now: number): When {
  const { every, tz = 'owner', until } = asked;
  requireZone(tz);
  const zone = tz === 'owner' ? owner : tz;
  const end = until === undefined ? {} : { expiresAt: endOf(until, zone) };
  if (every === undefined) {
    if (until !== undefined) wrong('only something that repeats has an end', 'until');
    return { trigger: onceOf(asked.at, tz, zone, now), ...(tz === 'owner' ? {} : { zone }) };
  }
  const { expr, from } = cronOf(every.trim(), asked.at?.trim(), zone);
  parseCron(expr);
  return { trigger: { kind: 'cron', expr, tz }, ...(from === undefined ? {} : { from }), ...end };
}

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

function cronOf(every: string, at: string | undefined, zone: string): { expr: string; from?: number } {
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
  return { expr: `${time} ${dayInMonth(day.day)} * *`, ...from };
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
/** The part of the recurrence rules that a clock with fixed hours can keep. */
function ruleOf(rule: string, at: string | undefined, zone: string): { expr: string; from?: number } {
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
  const [freq = '', interval = '1'] = [take('FREQ'), take('INTERVAL')];
  const [byDay, byMonthDay, byHour, byMinute] = ['BYDAY', 'BYMONTHDAY', 'BYHOUR', 'BYMINUTE'].map(take);
  const [left] = parts.keys();
  if (left !== undefined || interval !== '1')
    notBuilt(left === undefined ? 'every second or third time' : left);
  const { hour, minute, day } =
    byHour === undefined ? timeOf(at) : { hour: byHour, minute: byMinute ?? '0', day: null };
  const time = `${minute} ${hour}`;
  const from = day === null ? {} : { from: wallAt(wallOf(day), zone) - 1 };
  const weekdays = (): string => {
    const named = (byDay ?? '').split(',').map((d) => DAYS[d]);
    return named.includes(undefined) ? notBuilt(`BYDAY=${byDay ?? ''}`) : named.join(',');
  };
  switch (freq) {
    case 'DAILY':
      return { expr: `${time} * * ${byDay === undefined ? '*' : weekdays()}`, ...from };
    case 'WEEKLY':
      if (byDay === undefined && day === null) return wrong('say on which day of the week', 'every');
      return { expr: `${time} * * ${byDay === undefined ? (day?.dayOfWeek ?? 0) % 7 : weekdays()}`, ...from };
    case 'MONTHLY': {
      if (byDay !== undefined) return notBuilt(`BYDAY=${byDay}`);
      const days = byMonthDay ?? day?.day;
      if (days === undefined) return wrong('say on which day of the month', 'every');
      const each = String(days)
        .split(',')
        .map((n) =>
          n === '-1' ? 'L' : /^\d{1,2}$/.test(n) ? dayInMonth(Number(n)) : notBuilt(`the day ${n}`),
        );
      return { expr: `${time} ${each.join(',')} * *`, ...from };
    }
    default:
      return notBuilt(`FREQ=${freq}`);
  }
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
