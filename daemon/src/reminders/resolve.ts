import {
  DAY_MINUTES,
  dayAloneTime,
  hour24,
  minutesOf,
  partFromNow,
  readBare,
  readAsOf,
  timeOf,
  windowOf,
} from './dayparts.ts';
import type { BareHour, DayPart, DayParts, ReadAs, When } from './form.ts';
import { BY_DAY, type Clock, type Day, type Rule, type Said } from './pieces.ts';

/** What the reader knows of the moment in which the sentence was said. */
export interface Moment {
  now: number;
  zone: string;
  parts: DayParts;
  space: string;
  /** A word of the morning or of the evening that stands anywhere in the sentence (R-495, point 1). */
  word: 'am' | 'pm' | null;
}
export interface Resolved {
  when: When;
  bare?: BareHour;
  readAs?: ReadAs;
}

const MINUTE = 60_000;
/** Between midnight and this hour nobody knows which day "tomorrow" is. */
const DAWN = 5;
const YEAR_AHEAD = 1;

const local = (m: Moment): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(m.now).toZonedDateTimeISO(m.zone);
const minutesNow = (d: Temporal.ZonedDateTime): number => d.hour * 60 + d.minute;

/** The one meaning of what was said, or null when there is none, or more than one. */
export function resolve(said: Said, m: Moment): Resolved | null {
  const { rule, place, until, except, span, interval } = said;
  if (interval !== undefined) return null;
  if (place !== undefined) return Object.keys(said).length === 1 ? { when: place } : null;
  if (rule !== undefined) return repeats(rule, said, m);
  if (until !== undefined || except !== undefined) return null;
  if (span !== undefined) {
    if (Object.keys(said).length > 1) return null;
    // To the minute, and never sooner than was asked.
    const at = Math.ceil(m.now / MINUTE) * MINUTE + span * MINUTE;
    return { when: { at: Temporal.Instant.fromEpochMilliseconds(at).toString({ smallestUnit: 'second' }) } };
  }
  return once(said, m);
}

function once(said: Said, m: Moment): Resolved | null {
  const today = local(m);
  const day = said.day === undefined && said.week === undefined ? null : dateOf(said, m);
  if (day === null && (said.day !== undefined || said.week !== undefined)) return null;
  const isToday = day?.equals(today.toPlainDate()) === true;
  const found = timeOn(said, day === null ? 'none' : isToday ? 'today' : 'other', m);
  if (found === null) return null;
  const date = (day ?? today.toPlainDate()).add({ days: Math.floor(found.minutes / DAY_MINUTES) });
  const at = `${date.toString()}T${timeOf(found.minutes)}`;
  const due = Temporal.PlainDateTime.from(at).toZonedDateTime(m.zone).epochMilliseconds;
  if (due <= m.now) return null;
  return { when: { at }, ...guessed(said, found.bare) };
}
/** What of the time code had to fill in. */
function guessed({ clock, part }: Said, bare: BareHour | undefined): Pick<Resolved, 'bare' | 'readAs'> {
  const readAs = readAsOf({ hasHour: clock !== undefined, part, bare });
  return { ...(bare === undefined ? {} : { bare }), ...(readAs === undefined ? {} : { readAs }) };
}

/** The date that was named, or null when it is over or can be two. */
export function dateOf(said: Pick<Said, 'day' | 'week'>, m: Moment): Temporal.PlainDate | null {
  const now = local(m);
  const today = now.toPlainDate();
  const { day, week } = said;
  if (week === true) {
    const monday = today.add({ days: 8 - today.dayOfWeek });
    if (day === undefined) return monday;
    return day.is === 'weekday' && day.next === undefined ? monday.add({ days: day.weekday - 1 }) : null;
  }
  if (day === undefined) return null;
  switch (day.is) {
    case 'ahead':
      return day.days === 1 && now.hour < DAWN ? null : today.add({ days: day.days });
    case 'weekday': {
      const away = (day.weekday - today.dayOfWeek + 7) % 7;
      // Said on a Friday, "Friday" may be today, so nobody guesses.
      if (away === 0) return day.next === true ? today.add({ days: 7 }) : null;
      // "Next Friday" is the coming one only when that lies in the next week.
      if (day.next === true && today.dayOfWeek + away <= 7) return null;
      return today.add({ days: away });
    }
    case 'date':
      return calendarDate(day, today);
  }
}
function calendarDate(
  { day, month, year, weekday }: Day & { is: 'date' },
  today: Temporal.PlainDate,
): Temporal.PlainDate | null {
  const on = (y: number, mo: number): Temporal.PlainDate | null => {
    const first = Temporal.PlainDate.from({ year: y, month: mo, day: 1 });
    return day > first.daysInMonth ? null : first.with({ day });
  };
  const fits = (d: Temporal.PlainDate | null): d is Temporal.PlainDate =>
    d !== null && Temporal.PlainDate.compare(d, today) > 0;
  let found: Temporal.PlainDate | null = null;
  if (month !== undefined) {
    if (year === undefined && today.month === month && today.day === day) return null;
    const own = on(year ?? today.year, month);
    found = fits(own) ? own : year === undefined ? on(today.year + YEAR_AHEAD, month) : null;
  } else {
    if (today.day === day) return null;
    for (let n = 0; n < 3 && !fits(found); n++) {
      const first = today.with({ day: 1 }).add({ months: n });
      found = on(first.year, first.month);
    }
  }
  if (!fits(found)) return null;
  return weekday === undefined || found.dayOfWeek === weekday ? found : null;
}

interface TimeFound {
  /** Of the day that was named, or of today: beyond 1,440 it is the next one. */
  minutes: number;
  bare?: BareHour;
}
function timeOn(said: Said, day: 'none' | 'today' | 'other', m: Moment): TimeFound | null {
  const { clock, part } = said;
  const now = local(m);
  const at = minutesNow(now);
  if (clock === undefined) {
    if (part === undefined) {
      const minutes = minutesOf(dayAloneTime(m.parts, m.space));
      return day === 'other' ? { minutes } : null;
    }
    if (day === 'other')
      return said.isThis === true || part === 'tonight' ? null : { minutes: minutesOf(m.parts.times[part]) };
    if (day === 'today' && at > windowOf(part, m.parts).to) return null;
    return { minutes: partFromNow(part, m.parts, { minutes: at, seconds: now.second }) };
  }
  if (part !== undefined) {
    const minutes = clockInPart(clock, part);
    // "Tomorrow at 9 ... tonight" speaks of two times.
    if (minutes === null || (day === 'other' && (said.isThis === true || part === 'tonight'))) return null;
    if (day === 'other') return minutes >= DAY_MINUTES || isSmallHours(minutes) ? null : { minutes };
    // "At 2 at night", said at one: the same night.
    if (part === 'night' && minutes - DAY_MINUTES > at) return { minutes: minutes - DAY_MINUTES };
    if (minutes > at) return { minutes };
    // "At 7 this morning" is over; "at 7 in the morning" is tomorrow's.
    return day === 'today' || said.isThis === true ? null : { minutes: minutes + DAY_MINUTES };
  }
  if (clock.is24 === true || clock.half !== undefined) {
    const minutes = fixed(clock);
    // Midnight with a day has two meanings.
    if (minutes === 0 && day !== 'none') return null;
    if (day === 'other' || minutes > at) return { minutes };
    return day === 'today' ? null : { minutes: minutes + DAY_MINUTES };
  }
  return readBare({ hour: clock.hour, minute: clock.minute, word: m.word, day }, m.parts.otherHalf, at);
}
const isSmallHours = (minutes: number): boolean => minutes < DAWN * 60;
const fixed = ({ hour, minute, half }: Clock): number =>
  (half === undefined ? hour : hour24(hour, half)) * 60 + minute;

/** The hours, as they are said, that each part of the day can hold, and the half they are in. */
const HOURS: Readonly<Record<DayPart, { from: number; to: number }>> = {
  ...{ morning: { from: 1, to: 11 }, noon: { from: 11, to: 14 }, after_lunch: { from: 12, to: 16 } },
  ...{ afternoon: { from: 12, to: 18 }, end_of_day: { from: 15, to: 20 }, evening: { from: 16, to: 23 } },
  ...{ tonight: { from: 17, to: 24 }, night: { from: 19, to: 28 } },
};
/** "8 tonight", "2 in the afternoon", "2 at night": the part says the half. Beyond 24 hours it is the day after. */
function clockInPart(clock: Clock, part: DayPart): number | null {
  const { from, to } = HOURS[part];
  const base = fixed(clock);
  const all = clock.is24 === true || clock.half !== undefined ? [0, 24] : [0, 12, 24];
  const hour = clock.half === undefined && clock.is24 !== true ? clock.hour % 12 : Math.floor(base / 60);
  const found = all.map((n) => hour + n).filter((h) => h >= from && h <= to);
  const [one, ...more] = found;
  return one === undefined || more.length > 0 ? null : one * 60 + clock.minute;
}

// -- What repeats

function repeats(rule: Rule, said: Said, m: Moment): Resolved | null {
  if (said.week !== undefined || said.span !== undefined) return null;
  const { day, clock, part } = said;
  const r: Rule = { ...rule };
  if (day !== undefined) {
    if (r.freq === 'WEEKLY' && r.byDay === undefined && day.is === 'weekday' && day.next === undefined)
      r.byDay = [BY_DAY[day.weekday - 1] ?? ''];
    else if (r.freq === 'MONTHLY' && day.is === 'date' && day.month === undefined) r.byMonthDay = day.day;
    else if (r.freq === 'YEARLY' && day.is === 'date' && day.month !== undefined && day.year === undefined) {
      r.byMonth = day.month;
      r.byMonthDay = day.day;
    } else return null;
  }
  // "Every week" with no day, or "every month" with no date, says nothing that code may guess.
  if (r.freq === 'WEEKLY' && r.byDay === undefined) return null;
  if (r.freq === 'MONTHLY' && r.byMonthDay === undefined && r.byDay === undefined) return null;
  if (r.freq === 'YEARLY' && r.byMonthDay === undefined) return null;
  const time = timeOn(
    { ...(clock === undefined ? {} : { clock }), ...(part === undefined ? {} : { part }) },
    'other',
    m,
  );
  const except: string[] = [];
  for (const e of said.except ?? []) {
    if ('holidays' in e) except.push('holidays');
    else if ('byDay' in e) {
      const left = (r.byDay ?? (r.freq === 'DAILY' ? [...BY_DAY] : [])).filter((d) => !e.byDay.includes(d));
      if (r.freq === 'MONTHLY' || r.freq === 'YEARLY' || (r.interval ?? 1) > 1 || left.length === 0)
        return null;
      r.freq = 'WEEKLY';
      r.byDay = left;
    } else {
      const date = dateOf(e, m);
      if (date === null) return null;
      except.push(date.toString());
    }
  }
  const until = said.until === undefined ? null : dateOf({ day: said.until }, m);
  if (time === null || time.minutes >= DAY_MINUTES || (said.until !== undefined && until === null))
    return null;
  const every = ruleText(r, time.minutes, until);
  return {
    when: { every, ...(except.length === 0 ? {} : { except }) },
    ...guessed(said, time.bare),
  };
}
/** The parts of a rule in the order of the standard. A time that is not named is left out. */
export function ruleText(r: Partial<Rule>, minutes: number | null, until: Temporal.PlainDate | null): string {
  const parts: [string, string | number | undefined][] = [
    ['FREQ', r.freq],
    ['INTERVAL', r.interval],
    ['BYDAY', r.byDay?.join(',')],
    ['BYMONTHDAY', r.byMonthDay],
    ['BYMONTH', r.byMonth],
    ['BYSETPOS', r.bySetPos],
    ['BYHOUR', minutes === null ? undefined : Math.floor(minutes / 60)],
    ['BYMINUTE', minutes === null ? undefined : minutes % 60],
    // The last day counts whole.
    ['UNTIL', until === null ? undefined : `${until.toString().replaceAll('-', '')}T235959`],
  ];
  return parts.flatMap(([name, v]) => (v === undefined ? [] : [`${name}=${v}`])).join(';');
}
