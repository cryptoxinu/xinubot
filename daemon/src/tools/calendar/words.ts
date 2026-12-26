import type { JsonObject } from '@xinu/proto';
import { localWhen } from '../../engine/zone.ts';
import type { CalendarEvent, EventTime } from '../../connectors/calendar/index.ts';
import {
  dayAfter,
  dayIn,
  instantIn,
  instantOf,
  isOneClock,
  localIn,
  midnightOf,
  offsetIfTwice,
  utcOf,
} from '../../connectors/calendar/time.ts';
import { XinuError } from '../../errors.ts';

const MOST_NAMED = 40;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

/**
 * A time that a model writes: one with its offset, or a day or a time on the clock of the owner. `isEnd`: a day that ends
 * something is in it as a whole.
 */
export function momentIn(text: string, field: string, zone: string, isEnd = false): number {
  try {
    if (DAY.test(text)) return midnightOf(isEnd ? dayAfter(text) : text, zone);
    if (LOCAL.test(text)) return instantOf(text, zone);
  } catch {
    throw new XinuError('invalid_argument', 'there is no such day or time', { field });
  }
  return instantIn(text, field);
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** The day of the week is worked out here, for a model that counts days is sometimes wrong by one. */
export const dayName = (day: string): string => `${DAYS[Temporal.PlainDate.from(day).dayOfWeek - 1]} ${day}`;
/** `10:15`, and `02:15 (+01:00)` in the night in which the clocks show that twice. */
function clock(at: number, zone: string): string {
  const offset = offsetIfTwice(at, zone);
  return `${localIn(at, zone).slice(11, 16)}${offset === '' ? '' : ` (${offset})`}`;
}

/** `Thu 2027-03-04 10:15–11:00`, on the clock of this zone. */
export function spanText(start: number, end: number, zone: string): string {
  const [from, to] = [localIn(start, zone), localIn(end, zone)];
  const until =
    from.slice(0, 10) === to.slice(0, 10)
      ? clock(end, zone)
      : `${dayName(to.slice(0, 10))} ${clock(end, zone)}`;
  return `${dayName(from.slice(0, 10))} ${clock(start, zone)}–${until}`;
}
/** Of whole days, the last one named and not the one after it. */
export function daysText(first: string, after: string): string {
  const last = dayAfter(after, -1);
  return last <= first ? `${dayName(first)}, all day` : `${dayName(first)} to ${dayName(last)}, all day`;
}
type Timed = Extract<EventTime, { kind: 'timed' }>;
export const isTimed = (t: EventTime): t is Timed => t.kind === 'timed';

/** The time of an event for the owner, and beside it that of its own zone where it has another. */
export function whenText(start: EventTime, end: EventTime, zone: string): string {
  if (!isTimed(start) || !isTimed(end))
    return daysText(
      isTimed(start) ? start.at.slice(0, 10) : start.date,
      isTimed(end) ? end.at.slice(0, 10) : end.date,
    );
  const [from, to] = [utcOf(start, zone), utcOf(end, zone)];
  const own = `${spanText(from, to, zone)} (${zone})`;
  if ([start, end].every((t) => isOneClock(t.timeZone, zone, from))) return own;
  // A flight begins on one clock and ends on another.
  const at = (t: Timed): string =>
    `${dayName(t.at.slice(0, 10))} ${clock(utcOf(t, zone), t.timeZone)} (${t.timeZone})`;
  return isOneClock(start.timeZone, end.timeZone, from)
    ? `${own}, there ${spanText(from, to, start.timeZone)} (${start.timeZone})`
    : `${own}, there from ${at(start)} to ${at(end)}`;
}
/** Of a time that comes twice, `when` and the two in UTC say which one it is. */
function plain(t: EventTime & { second?: true }): JsonObject {
  const shown = { ...t };
  delete shown.second;
  return shown;
}
export const nowText = (now: number, zone: string): string =>
  `${dayName(dayIn(now, zone)).slice(0, 3)} ${localWhen(now, zone)}`;

/** The facts of an event as a bot reads them. Its notes stand in a block of their own. */
export function eventFacts(e: CalendarEvent, zone: string, calendar: string): JsonObject {
  return {
    ...{ id: e.id, account: e.accountId, calendar, version: e.version, title: e.title },
    ...{ when: whenText(e.start, e.end, zone), start: plain(e.start), end: plain(e.end) },
    ...{ startUtc: new Date(e.startUtc).toISOString(), endUtc: new Date(e.endUtc).toISOString() },
    ...(e.location === undefined ? {} : { location: e.location }),
    ...(e.seriesId === null ? {} : { repeats: e.recurrence ?? true }),
    ...(e.status === 'confirmed' ? {} : { status: e.status }),
    ...(e.isFree ? { shownAsFree: true } : {}),
    ...(e.isOnline === true ? { online: true } : {}),
    ...(e.myResponse === undefined ? {} : { ownersAnswer: e.myResponse }),
    ...(e.isMine ? {} : { calledBy: e.organiser ?? 'somebody else' }),
    ...(e.attendees.length === 0
      ? {}
      : {
          people: e.attendees.slice(0, MOST_NAMED).map(({ address, name, response, isMe }) => ({
            ...{ address, answer: response },
            ...(name === undefined ? {} : { name }),
            ...(isMe === true ? { owner: true } : {}),
          })),
          ...(e.attendees.length > MOST_NAMED ? { morePeople: e.attendees.length - MOST_NAMED } : {}),
        }),
    ...(e.attendeesKnown ? {} : { note: 'the service does not say who else is invited' }),
  };
}
