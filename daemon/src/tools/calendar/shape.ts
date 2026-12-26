import { createHash } from 'node:crypto';
import { plainText } from '../../connectors/calendar/like.ts';
import { utcOf } from '../../connectors/calendar/time.ts';
import type { EventChanges, FoundEvent } from '../../connectors/calendar/index.ts';

// Everything that is read of an event, as one digest. With it a change whose answer was lost is told from one that somebody
// else has made since: the digest is signed with the change, and no text of the event stands in it.

const TEXTS = ['title', 'location', 'notes', 'recurrence'] as const;

function digest(e: Partial<FoundEvent>, d: EventChanges): string {
  const people = d.attendees ?? (e.attendees ?? []).filter((x) => x.isMe !== true).map((x) => x.address);
  const said = [
    ...TEXTS.map((k) => plainText(d[k] ?? e[k])),
    // By the moment, for a service may write the zone of it by another name.
    ...[d.start ?? e.start, d.end ?? e.end].map((t) => (t?.kind === 'timed' ? utcOf(t, 'UTC') : t?.date)),
    people.map((x) => x.toLowerCase()).sort(),
    [...(e.rooms ?? [])].sort(),
    ...[e.isFree ?? false, e.status ?? 'confirmed', e.attendeesKnown ?? true],
  ];
  return createHash('sha256').update(JSON.stringify(said)).digest('hex');
}
/** The event as it is. */
export const shapeOf = (e: FoundEvent): string => digest(e, {});
/** As it will be when this is done to it, and nothing else. Null: it is still to be made. */
export const shapeAfter = (e: FoundEvent | null, d: EventChanges): string => digest(e ?? {}, d);
