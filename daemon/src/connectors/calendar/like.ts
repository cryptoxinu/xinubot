import { isSameClock, isSameTime } from './time.ts';
import type { EventChanges, FoundEvent } from './types.ts';

/** As it is compared: a service may end its lines in another way, and leaves out the empty ones around a text. */
export const plainText = (s: string | undefined): string => (s ?? '').replaceAll('\r\n', '\n').trim();

/** An old copy or a cancellation says nothing about a change or an answer that was just sent. */
export const isLater = (e: FoundEvent, version: string | null): boolean =>
  e.status !== 'cancelled' && e.version !== '' && e.version !== version;

/** A change of guests needs the whole list in the reply, even when the last guest was taken off. */
export const showsChanges = (e: FoundEvent, d: EventChanges): boolean =>
  (d.attendees === undefined || (e.attendeesKnown && e.attendeesAbsent !== true)) && isLike(e, d);

/** Whether an event has these values, as far as they are said. */
export function isLike(e: FoundEvent, d: EventChanges): boolean {
  const texts = (['title', 'location', 'notes', 'recurrence'] as const).every(
    (k) => d[k] === undefined || plainText(e[k]) === plainText(d[k]),
  );
  const sorted = (all: readonly string[]): string => JSON.stringify(all.map((x) => x.toLowerCase()).sort());
  const invited = e.attendees.filter((x) => x.isMe !== true).map((x) => x.address);
  const isSame = (e.recurrence ?? '') === '' ? isSameTime : isSameClock;
  return (
    texts &&
    (d.start === undefined || isSame(e.start, d.start)) &&
    (d.end === undefined || isSame(e.end, d.end)) &&
    (d.attendees === undefined || sorted(invited) === sorted(d.attendees))
  );
}
