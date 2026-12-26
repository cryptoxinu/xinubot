import { XinuError } from '../../errors.ts';
import { WINDOWS_ZONES } from './windows-zones.ts';

/** UTC in milliseconds, the end not included. */
export interface TimeRange {
  start: number;
  end: number;
}
/**
 * `2027-03-04T10:15` on the clock of an IANA zone, or a day that belongs to no zone and is never moved. `second`: the clocks
 * go back then, and of the two times that look alike it is the later one.
 */
export type EventTime =
  { kind: 'timed'; at: string; timeZone: string; second?: true } | { kind: 'all_day'; date: string };

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MINUTE_MS = 60_000;

const wrong = (what: string, details: Record<string, string>): never => {
  throw new XinuError('invalid_argument', what, details);
};

/** The IANA name of a zone, also of one that Outlook writes in its own way. Null: nobody knows it. */
export function zoneNamed(name: string): string | null {
  const known = WINDOWS_ZONES[name] ?? name;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: known }).resolvedOptions().timeZone === ''
      ? null
      : known;
  } catch {
    return null;
  }
}

const zoned = (at: number, zone: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
const wallOf = (d: Temporal.PlainDateTime): string => d.toString({ smallestUnit: 'minute' });

export const localIn = (at: number, zone: string): string => wallOf(zoned(at, zone).toPlainDateTime());
export const dayIn = (at: number, zone: string): string => zoned(at, zone).toPlainDate().toString();
export const midnightOf = (day: string, zone: string): number =>
  Temporal.PlainDate.from(day).toZonedDateTime(zone).epochMilliseconds;
export const dayAfter = (day: string, days = 1): string =>
  Temporal.PlainDate.from(day).add({ days }).toString();

/**
 * What a clock on the wall says there. A time that the clocks skip counts on from before them, and one that comes twice is
 * the first of the two unless it is said otherwise, both as RFC 5545 says.
 */
export const instantOf = (local: string, zone: string, isSecond = false): number =>
  Temporal.PlainDateTime.from(local).toZonedDateTime(zone, {
    disambiguation: isSecond ? 'later' : 'compatible',
  }).epochMilliseconds;
/** `days`: the zone in which a whole day begins at midnight. */
export const utcOf = (t: EventTime, days: string): number =>
  t.kind === 'timed' ? instantOf(t.at, t.timeZone, t.second) : midnightOf(t.date, days);
/** A moment on the clock of a zone, so that it leads back to that very moment. */
export function timedAt(at: number, timeZone: string): Extract<EventTime, { kind: 'timed' }> {
  const local = localIn(at, timeZone);
  const isSecond = at - instantOf(local, timeZone) >= MINUTE_MS;
  return { kind: 'timed', at: local, timeZone, ...(isSecond ? { second: true } : {}) };
}
/** Whether the clocks there ever show this time. In the night in which they go forward some are left out. */
export const isThere = (t: EventTime): boolean =>
  t.kind === 'all_day' || localIn(utcOf(t, 'UTC'), t.timeZone) === t.at;
/** The same moment, or the same day: a service may write the zone of it by another name. */
export const isSameTime = (a: EventTime, b: EventTime): boolean =>
  a.kind === 'all_day'
    ? b.kind === 'all_day' && a.date === b.date
    : b.kind === 'timed' && utcOf(a, 'UTC') === utcOf(b, 'UTC');

/** So far ahead two zones are compared: laws change more often than that. */
const ALIKE_YEARS = 3;
/** Whether the clocks of two zones show the same from this moment on: `Europe/Berlin` and `Europe/Vienna` do. */
export function isOneClock(a: string, b: string, from: number): boolean {
  if (a === b) return true;
  const until = from + ALIKE_YEARS * 366 * 24 * 60 * MINUTE_MS;
  const turns = (zone: string): string => {
    const all: string[] = [];
    let at: Temporal.ZonedDateTime | null = zoned(from, zone);
    let offset = '';
    while (at !== null && at.epochMilliseconds < until) {
      // Some changes are of the name alone.
      if (at.offset !== offset) all.push(`${at.epochMilliseconds}${at.offset}`);
      ({ offset } = at);
      at = at.getTimeZoneTransition('next');
    }
    return all.join(' ');
  };
  return turns(a) === turns(b);
}
/** The same for something that repeats: every one of it is at the same moment, and not the first alone. */
export const isSameClock = (a: EventTime, b: EventTime): boolean =>
  isSameTime(a, b) &&
  (a.kind === 'all_day' || b.kind === 'all_day' || isOneClock(a.timeZone, b.timeZone, utcOf(a, 'UTC')));

/** What the clocks are ahead of UTC then, for a time that they show twice: nothing else says which of the two it is. */
export function offsetIfTwice(at: number, zone: string): string {
  const there = zoned(at, zone);
  const wall = there.toPlainDateTime();
  const all = (['earlier', 'later'] as const).map((disambiguation) =>
    wall.toZonedDateTime(zone, { disambiguation }),
  );
  const isTwice = new Set(all.filter((d) => d.toPlainDateTime().equals(wall)).map((d) => d.offset)).size > 1;
  return isTwice ? there.offset : '';
}
/**
 * A time that somebody wants to write into a calendar (rule 3). One that the clocks skip is refused with the next one that
 * there is; of one that comes twice the first is taken, and `twice` says so.
 */
export function checkedTime(t: EventTime, field: string): { time: EventTime; twice: boolean } {
  if (t.kind === 'all_day') {
    if (!DAY.test(t.date) || !isDay(t.date))
      wrong('there is no such day; give one such as 2027-03-04', { field });
    return { time: t, twice: false };
  }
  const zone = zoneNamed(t.timeZone);
  if (zone === null) return wrong('nobody knows this time zone; name one such as Europe/Vienna', { field });
  if (!LOCAL.test(t.at))
    return wrong('give the time on the clock there, such as 2027-03-04T10:15', { field });
  let plain: Temporal.PlainDateTime;
  try {
    plain = Temporal.PlainDateTime.from(t.at, { overflow: 'reject' });
  } catch {
    return wrong('there is no such day or time', { field });
  }
  const time = { ...t, timeZone: zone };
  const first = plain.toZonedDateTime(zone, { disambiguation: 'earlier' });
  const second = plain.toZonedDateTime(zone, { disambiguation: 'later' });
  if (first.epochMilliseconds === second.epochMilliseconds) return { time, twice: false };
  if (first.toPlainDateTime().equals(plain)) return { time, twice: true };
  const change = first.getTimeZoneTransition('next') ?? second;
  return wrong('the clocks go forward then, so this time does not exist there', {
    ...{ field, next: wallOf(change.toPlainDateTime()) },
  });
}
function isDay(day: string): boolean {
  try {
    Temporal.PlainDate.from(day, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

/** An instant as a model writes it: with `Z` or an offset, for a time without one means another moment to each reader. */
export function instantIn(text: string, field: string): number {
  if (!/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text))
    return wrong('give the time with its offset, such as 2027-03-04T10:15:00+01:00', { field });
  try {
    return Temporal.Instant.from(text).epochMilliseconds;
  } catch {
    return wrong('there is no such time', { field });
  }
}

/** Whether a whole day, or several, lie in what is asked for, by the days of whoever asks. No zone moves them. */
export function daysMeet(first: string, after: string, r: TimeRange, zone: string): boolean {
  return first <= dayIn(r.end - 1, zone) && after > dayIn(r.start, zone);
}

// -- Free and busy

/** Joined where they touch or overlap, in order, and cut to the range. */
export function joined(all: readonly TimeRange[], within?: TimeRange): TimeRange[] {
  const out: TimeRange[] = [];
  const cut = all
    .map((r) =>
      within === undefined
        ? { ...r }
        : { start: Math.max(r.start, within.start), end: Math.min(r.end, within.end) },
    )
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  for (const r of cut) {
    const last = out.at(-1);
    if (last !== undefined && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push(r);
  }
  return out;
}

export interface Hours {
  /** `09:00` on the clock of `zone`. */
  dayStart: string;
  /** `24:00` is the end of the day. */
  dayEnd: string;
  zone: string;
  minMinutes: number;
}
/** What is left of the hours of each day. On the day of a clock change the hours are those that the clock shows. */
export function freeIn(range: TimeRange, busy: readonly TimeRange[], h: Hours): TimeRange[] {
  const taken = joined(busy, range);
  const out: TimeRange[] = [];
  for (let day = dayIn(range.start, h.zone); day <= dayIn(range.end - 1, h.zone); day = dayAfter(day)) {
    const until =
      h.dayEnd === '24:00' ? midnightOf(dayAfter(day), h.zone) : instantOf(`${day}T${h.dayEnd}`, h.zone);
    let at = Math.max(range.start, instantOf(`${day}T${h.dayStart}`, h.zone));
    const end = Math.min(range.end, until);
    for (const b of [...taken.filter((x) => x.end > at && x.start < end), { start: end, end }]) {
      if (b.start - at >= h.minMinutes * MINUTE_MS) out.push({ start: at, end: b.start });
      at = Math.max(at, b.end);
    }
  }
  return out;
}
