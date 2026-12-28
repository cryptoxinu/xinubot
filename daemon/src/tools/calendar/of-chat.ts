import type { JsonObject, Labels } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Account } from '../../connections/types.ts';
import { type CalendarEvent, eventId } from '../../connectors/calendar/index.ts';
import { isLike } from '../../connectors/calendar/like.ts';
import { isSameClock, utcOf } from '../../connectors/calendar/time.ts';
import type { Reader } from '../../engine/rows.ts';
import { handleOf } from '../../policy/case.ts';
import type { Aim } from './change.ts';
import { wholeOf } from './outcome.ts';
import { eventFacts } from './words.ts';

// An event that a chat has made itself tells that chat nothing new. Its answer is then no private content, so that a
// permission for guests or for a shared calendar covers the next event in the same chat too (R-608, point 4). Code finds
// that out here, field by field; whatever it cannot see to be so stays private, as everything that is read of a calendar.

/** Private in nothing. The account still stands with it, for that is where a purge of the account looks. */
export const chatLabels = (a: Account): Labels => ({
  ...{ spaces: [a.space], private: false, untrusted: false },
  privateSources: [a.id],
});

// A service can change fields that the call left alone. Undo just the requested changes in the answer and compare
// the result with the last version this chat wrote. The receipt needs no copy of the notes or guest addresses.
function contentsOf(e: CalendarEvent, zone: string, before: Aim['before'] = null): string {
  // Compare the fields the chat actually sees. The number for duplicate detection leaves out, among other
  // things, the clock of a single event, whether it blocks time and whether it is an online meeting.
  const guests = before?.attendees ?? e.attendees.filter((x) => x.isMe !== true).map((x) => x.address);
  const prior = { ...e, ...before, version: '', attendees: [] };
  const facts = eventFacts(
    {
      ...prior,
      location: prior.location ?? '',
      startUtc: before?.start === undefined ? e.startUtc : utcOf(before.start, zone),
      endUtc: before?.end === undefined ? e.endUtc : utcOf(before.end, zone),
    },
    zone,
    e.calendarId,
  );
  return sha256Hex(canonicalJson({ facts, notes: prior.notes ?? '', guests: guests.map(handleOf).sort() }));
}

/** What the receipt keeps of such an event: this very version of it holds nothing but what the chat has written. */
export const markOf = (made: CalendarEvent, zone: string): JsonObject => ({
  version: made.version,
  ofChat: true,
  contents: contentsOf(made, zone),
});

/** Whether this chat has made, or last changed, exactly the version that was looked at, and nobody has put anything into it. */
export function isOfChat(
  r: Reader,
  aim: Aim,
  o: { threadId: string; binding: number; zone: string; made: CalendarEvent | null },
): boolean {
  // A series has versions for each of its days, and the one here says nothing of the others.
  if (aim.eventId === null || aim.version === null || aim.version === '' || aim.scope !== null) return false;
  const row = r
    .prepare(
      `SELECT json_extract(a.receipt, '$.ref.contents') AS contents FROM actions a JOIN runs u ON u.id = a.run_id
       WHERE u.thread_id = ? AND a.tool = 'calendar' AND a.account = ? AND a.binding = ? AND a.state = 'confirmed'
         AND json_extract(a.receipt, '$.ref.event') = ? AND json_extract(a.receipt, '$.ref.version') = ?
         AND json_extract(a.receipt, '$.ref.ofChat') = 1 LIMIT 1`,
    )
    .get([o.threadId, aim.account, o.binding, eventId(aim.calendarId, aim.eventId), aim.version]);
  if (row === undefined) return false;
  return o.made === null || row['contents'] === contentsOf(o.made, o.zone, aim.before);
}

/**
 * Whether the event that the service gave back is what was asked for and no more: no other word in it, no answer of a guest,
 * no room, nobody who is not named. `isBefore`: what stood in it before this change came from this chat too.
 */
export function holdsOnlyAsked(aim: Aim, made: CalendarEvent, isBefore: boolean): boolean {
  const { act, after } = aim;
  if (act !== 'create' && !(act === 'update' && isBefore)) return false;
  // Of a new one each field is compared, the empty ones too. Of a changed one the others are as this chat left them.
  const asked =
    act === 'create' ? { location: '', notes: '', recurrence: '', ...wholeOf(aim) } : { ...(after ?? {}) };
  return (
    isLike(made, asked) &&
    made.accountId === aim.account &&
    made.calendarId === aim.calendarId &&
    (asked.start === undefined || isSameClock(made.start, asked.start)) &&
    (asked.end === undefined || isSameClock(made.end, asked.end)) &&
    // The local clock only records minutes. The instant returned to the chat can also contain seconds.
    (asked.start?.kind !== 'timed' || utcOf(asked.start, 'UTC') === made.startUtc) &&
    (asked.end?.kind !== 'timed' || utcOf(asked.end, 'UTC') === made.endUtc) &&
    (act !== 'create' || (!made.isFree && !made.isOnline && made.myResponse === undefined)) &&
    (made.seriesId === null) === !made.recurrence &&
    made.isMine &&
    made.status === 'confirmed' &&
    made.attendeesKnown &&
    made.attendees.every((x) => x.isMe === true || x.response === 'none') &&
    made.rooms.length === 0 &&
    made.hidden.length === 0
  );
}

/** The guests as the call has written them: addresses, or the names of people. */
export const guestsIn = (args: unknown): string[] => {
  const { attendees, changes } = args as { attendees?: string[]; changes?: { attendees?: string[] } };
  return attendees ?? changes?.attendees ?? [];
};
/**
 * Whoever is meant, in the words of the call: an address that the call has written, and the name where the address was
 * looked up. How many more there are is said by a number, so that no address comes into the chat by this way.
 */
export function peopleAsNamed(handles: readonly string[], asWritten: readonly string[]) {
  const there = new Set(handles.map(handleOf));
  const written = [...new Set(asWritten)];
  const addresses = written.filter((x) => there.has(handleOf(x)));
  const names = written.filter((x) => !x.includes('@'));
  const named = [...addresses, ...names].slice(0, there.size);
  return { named, more: there.size - named.length };
}

/** The facts of such an event, without any address that the call did not write and without the name of the calendar. */
export function factsOfChat(made: CalendarEvent, zone: string, asWritten: readonly string[]): JsonObject {
  const facts = eventFacts({ ...made, attendees: [] }, zone, '');
  delete facts['calendar'];
  const guests = made.attendees.filter((x) => x.isMe !== true).map((x) => x.address);
  const { named: people, more } = peopleAsNamed(guests, asWritten);
  return {
    ...facts,
    ...(people.length === 0 ? {} : { people: people.map((who) => ({ who, answer: 'none' })) }),
    ...(more === 0 ? {} : { morePeople: more }),
  };
}
