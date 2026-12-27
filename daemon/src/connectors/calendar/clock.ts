import { type EventTime, dayAfter, timedAt, utcOf } from './time.ts';

// The clock of an event (R-633, point 8). One place for all services: whether it lasts for days or for hours, where its
// whole days begin, and what of its times is finer than the minute that is said here.

const MINUTE_MS = 60_000;

/** As whoever made it has said it: so many days, which are as long as the clocks make them, and so many minutes more. */
export interface Lasts {
  days: number;
  minutes: number;
}
/** From when to when. `lasts`: it says how long it lasts, and its end is only what comes of that. */
export interface Span {
  start: EventTime;
  end: EventTime;
  lasts?: Lasts;
}

const dateOf = (t: EventTime): string => (t.kind === 'timed' ? t.at.slice(0, 10) : t.date);

/** When something is over that begins then. */
export function endAfter(start: Extract<EventTime, { kind: 'timed' }>, { days, minutes }: Lasts): EventTime {
  const at = Temporal.Instant.fromEpochMilliseconds(utcOf(start, 'UTC'))
    .toZonedDateTimeISO(start.timeZone)
    .add({ days });
  return timedAt(at.epochMilliseconds + minutes * MINUTE_MS, start.timeZone);
}
/**
 * The end of an event that begins at `start` and lasts as long as this one: whole days by the calendar, and hours by the
 * clock unless it says days itself. An end in a zone of its own, as that of a flight, stays there, and else it goes along
 * into the zone of the start.
 */
export function lasting(like: Span, start: EventTime): EventTime {
  if (start.kind === 'all_day') {
    const { days } = Temporal.PlainDate.from(dateOf(like.start)).until(dateOf(like.end), {
      largestUnit: 'day',
    });
    return { kind: 'all_day', date: dayAfter(start.date, Math.max(1, days)) };
  }
  if (like.lasts !== undefined) return endAfter(start, like.lasts);
  if (like.start.kind !== 'timed' || like.end.kind !== 'timed') return start;
  const long = utcOf(like.end, 'UTC') - utcOf(like.start, 'UTC');
  const isApart = like.start.timeZone !== like.end.timeZone;
  return timedAt(utcOf(start, 'UTC') + long, isApart ? like.end.timeZone : start.timeZone);
}

/** Where a whole day of this event begins: where its service keeps it, or else with whoever asks. */
export const daysOf = (e: { days?: string } | null, owners: string): string => e?.days ?? owners;

/** Those of its two times of which the service has seconds. Whoever writes them back as they are said here loses these. */
export const finer = (startUtc: number, endUtc: number): ('start' | 'end')[] => [
  ...(startUtc % MINUTE_MS === 0 ? [] : (['start'] as const)),
  ...(endUtc % MINUTE_MS === 0 ? [] : (['end'] as const)),
];
