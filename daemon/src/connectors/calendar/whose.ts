import type { CalendarInfo, FoundEvent } from './types.ts';

// Whose a calendar is, who called a meeting, and what the owner said to it. One place for all services: only what a service
// vouches for itself makes something the owner's, and what nobody says is that of somebody unknown.

export type Whose = Pick<CalendarInfo, 'owner' | 'person' | 'ofNobodySaid'>;
/**
 * `isOwners`: null where the service does not say. `owner`: as it calls them, if it does. `isOnePersons`: it is the calendar
 * of one other person, if it is not the owner's.
 */
export function whoseIs(said: { isOwners: boolean | null; owner: string; isOnePersons: boolean }): Whose {
  if (said.isOwners === null) return { ofNobodySaid: true };
  if (said.isOwners) return {};
  const owner = said.owner || 'somebody else';
  return { owner, ...(said.isOnePersons ? { person: owner } : {}) };
}
/** Whether it is the owner's own, by proof. */
export const isOwners = (x: Whose): boolean => x.owner === undefined && x.ofNobodySaid !== true;

/**
 * Whether the owner called this one. `caller`: null where nobody says who did. Without guests it is an event of the calendar
 * itself then, and with them the meeting of a stranger.
 */
export const isCalledByOwner = (caller: 'owner' | 'other' | null, guests: number): boolean =>
  caller === 'owner' || (caller === null && guests === 0);

/** What a service says by its own knowledge, and not as somebody else has written it into the event. */
export interface Vouches {
  /** Who called the meeting. */
  caller: boolean;
  /** What the owner answered. */
  answer: boolean;
}
/**
 * How an event came into the calendar, as far as the event itself can show it: `own`, or `answered` with a yes or perhaps, or
 * `open`. The `says_…` say the same of themselves, and whoever wrote them can have put it there.
 */
export type Standing = 'own' | 'says_own' | 'answered' | 'says_answered' | 'open';
export function standingOf(
  e: Pick<FoundEvent, 'isMine' | 'myResponse' | 'attendees' | 'attendeesKnown'>,
  by: Vouches,
): Standing {
  if (e.isMine) return by.caller || (e.attendees.length === 0 && e.attendeesKnown) ? 'own' : 'says_own';
  if (e.myResponse !== 'accepted' && e.myResponse !== 'tentative') return 'open';
  return by.answer ? 'answered' : 'says_answered';
}
