import type { JsonObject, Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { type CalendarEvent, eventId } from '../../connectors/calendar/index.ts';
import { isLike } from '../../connectors/calendar/like.ts';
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

/** What the receipt keeps of such an event: this very version of it holds nothing but what the chat has written. */
export const markOf = (made: CalendarEvent): JsonObject => ({ version: made.version, ofChat: true });

/** Whether this chat has made, or last changed, exactly the version that was looked at, and nobody has put anything into it. */
export function isOfChat(r: Reader, aim: Aim, o: { threadId: string; binding: number }): boolean {
  // A series has versions for each of its days, and the one here says nothing of the others.
  if (aim.eventId === null || aim.version === null || aim.version === '' || aim.scope !== null) return false;
  return (
    r
      .prepare(
        `SELECT 1 FROM actions a JOIN runs u ON u.id = a.run_id
         WHERE u.thread_id = ? AND a.tool = 'calendar' AND a.account = ? AND a.binding = ? AND a.state = 'confirmed'
           AND json_extract(a.receipt, '$.ref.event') = ? AND json_extract(a.receipt, '$.ref.version') = ?
           AND json_extract(a.receipt, '$.ref.ofChat') = 1 LIMIT 1`,
      )
      .get([o.threadId, aim.account, o.binding, eventId(aim.calendarId, aim.eventId), aim.version]) !==
    undefined
  );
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
