import { isSameTime } from './time.ts';
import type { EventChanges, FoundEvent } from './types.ts';

/** As it is compared: a service may end its lines in another way, and leaves out the empty ones around a text. */
export const plainText = (s: string | undefined): string => (s ?? '').replaceAll('\r\n', '\n').trim();

/** Whether an event has these values, as far as they are said. */
export function isLike(e: FoundEvent, d: EventChanges): boolean {
  const texts = (['title', 'location', 'notes', 'recurrence'] as const).every(
    (k) => d[k] === undefined || plainText(e[k]) === plainText(d[k]),
  );
  const sorted = (all: readonly string[]): string => JSON.stringify(all.map((x) => x.toLowerCase()).sort());
  const invited = e.attendees.filter((x) => x.isMe !== true).map((x) => x.address);
  return (
    texts &&
    (d.start === undefined || isSameTime(e.start, d.start)) &&
    (d.end === undefined || isSameTime(e.end, d.end)) &&
    (d.attendees === undefined || sorted(invited) === sorted(d.attendees))
  );
}
