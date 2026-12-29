import type { AnsweringTimes } from '@xinu/proto';
import { type TimeRange, dayIn, freeIn } from '../../connectors/calendar/time.ts';
import type { Promised } from './store.ts';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** So far ahead a time is offered, and so soon at the earliest. */
const AHEAD_MS = 14 * DAY_MS;
const SOONEST_MS = 2 * 60 * MINUTE_MS;
const MOST = 30;
const MOST_A_DAY = 3;

/** In which the calendar is looked at. */
export const rangeFor = (now: number): TimeRange => ({ start: now + SOONEST_MS, end: now + AHEAD_MS });

const weekday = (at: number, zone: string): number =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).dayOfWeek % 7;

/**
 * Times that the owner allows and that are free, a few of each day. Each begins on a quarter of an hour, and those of one
 * day lie apart, so that a morning and an afternoon are both there.
 */
export function slotsIn(range: TimeRange, busy: readonly TimeRange[], a: AnsweringTimes): TimeRange[] {
  const length = a.minutes * MINUTE_MS;
  const quarter = 15 * MINUTE_MS;
  const byDay = new Map<string, TimeRange[]>();
  for (const o of a.open) {
    const hours = { dayStart: o.from, dayEnd: o.to, zone: a.zone, minMinutes: a.minutes };
    for (const free of freeIn(range, busy, hours)) {
      if (!o.days.includes(weekday(free.start, a.zone))) continue;
      const day = dayIn(free.start, a.zone);
      const all = byDay.get(day) ?? [];
      byDay.set(day, all);
      for (let at = Math.ceil(free.start / quarter) * quarter; at + length <= free.end; at += quarter)
        all.push({ start: at, end: at + length });
    }
  }
  return [...byDay.entries()]
    .sort(([x], [y]) => x.localeCompare(y))
    .flatMap(([, all]) => spread(all.sort((x, y) => x.start - y.start)))
    .slice(0, MOST);
}
/** Whether all of this time is free, and inside the hours that the owner has signed. */
export function fits(time: TimeRange, busy: readonly TimeRange[], a: AnsweringTimes): boolean {
  const minMinutes = (time.end - time.start) / MINUTE_MS;
  return a.open.some(
    (o) =>
      o.days.includes(weekday(time.start, a.zone)) &&
      freeIn(time, busy, { dayStart: o.from, dayEnd: o.to, zone: a.zone, minMinutes }).some(
        (free) => free.start === time.start && free.end === time.end,
      ),
  );
}
/** The first, one from the middle and the last. */
const spread = (all: readonly TimeRange[]): TimeRange[] => {
  if (all.length <= MOST_A_DAY) return [...all];
  const last = all.length - 1;
  return [0, Math.floor(last / 2), last].flatMap((i) => all[i] ?? []);
};

/** As it is said. */
export const spoken = (at: number, zone: string): string =>
  new Intl.DateTimeFormat('en-US', {
    ...{ weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone },
  }).format(at);
/** Of a promise, in words for the note to the owner. */
export const promiseWords = (p: Promised): string =>
  p.event === null
    ? p.what
    : `${p.kind === 'move' ? 'Moved to' : 'Appointment:'} ${spoken(p.event.start, p.event.zone)}`;
