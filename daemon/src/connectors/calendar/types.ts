import type { Account, Credentials } from '../../connections/types.ts';
import type { Lasts } from './clock.ts';
import type { EventTime, TimeRange } from './time.ts';
import type { Vouches } from './whose.ts';

export type { EventTime, TimeRange } from './time.ts';

export type Response = 'accepted' | 'declined' | 'tentative';
export interface Attendee {
  address: string;
  name?: string;
  response: Response | 'none';
  /** The owner of the account. */
  isMe?: true;
}
/** One event of a service, as it says it. Ids are those of the service. */
export interface FoundEvent {
  id: string;
  seriesId: string | null;
  /** Of the event itself; `writable` says nothing of it. Empty: the service has not said it, and nothing is written then. */
  version: string;
  /** The number that it keeps in whichever calendar it is put, where its id does not. */
  ref?: string;
  /** The number that whoever made it gave it, where the service keeps that beside an id of its own. */
  number?: string;
  title: string;
  start: EventTime;
  end: EventTime;
  startUtc: number;
  endUtc: number;
  /** It says so many days itself, and no hour at which it ends. */
  lasts?: Lasts;
  /** The zone in which its whole days begin, where the service keeps one with the event itself. */
  days?: string;
  location?: string;
  notes?: string;
  organiser?: string;
  /** The owner called this meeting (`whose.ts`), so a change of it goes to everybody who was invited. */
  isMine: boolean;
  attendees: Attendee[];
  /** False: the service holds more of them than it says, or none may be read. */
  attendeesKnown: boolean;
  /** An omitted empty list can describe a solo event, but cannot prove that a guest was removed. */
  attendeesAbsent?: true;
  /** Rooms and things that are booked with it. They are nobody, and whoever keeps them hears of a change. */
  rooms: string[];
  myResponse?: Response | 'none';
  /** Of the event that a series is made of. */
  recurrence?: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  /** It takes no time: it is shown as free, or it is a birthday or a place of work. */
  isFree: boolean;
  /** A meeting with an address to join, which the service keeps in the text of the event. */
  isOnline?: true;
  /** Files hang on it, which everybody who is invited gets. Nobody here reads them. */
  holdsFiles?: true;
  /** Once it was deleted, `restore` makes the same of it again, with nothing left out. */
  comesBack?: true;
  /** Of these the service has more than is said here, and whoever writes over them cannot bring that back. */
  richer?: ('location' | 'notes' | 'start' | 'end')[];
  /** Single days are taken out of its series, put into it or changed in it, at times that the service keeps. */
  fixedDays?: true;
  /** So many minutes before it the service reminds the owner, where `restore` has to say so. Null: it does not. */
  reminder?: number | null;
}
/** What a bot reads. `id` holds the calendar too, as an id of a service may be that of several calendars. */
export interface CalendarEvent extends FoundEvent {
  accountId: string;
  calendarId: string;
  /** Texts out of which something was taken that would let somebody in. What stands here is not what the service has. */
  hidden: ('title' | 'location' | 'notes')[];
}

export interface CalendarInfo {
  id: string;
  name: string;
  /** Null: the service does not say, and the zone of the owner holds. */
  timeZone: string | null;
  writable: boolean;
  /** Where an event goes when nobody says where. */
  isDefault: boolean;
  /** Somebody else has it, and lets the owner see it. */
  owner?: string;
  /** The service does not say whose it is. Nobody takes it for the owner's own then, nor for that of somebody else. */
  ofNobodySaid?: true;
  /** It is the calendar of one other person: it says when they are busy, and nothing of the owner. */
  person?: string;
  /** Changes whenever anything in it does. A service that has none is read anew each time. */
  stamp?: string;
}
/** Who can see a calendar beside the owner. `unknown` when the service cannot say (rule S1). */
export type StoreAudience = 'own' | 'others' | 'unknown';
export interface Seen {
  audience: StoreAudience;
  /** Each of the others, by an address or in words. Whoever sees no more than busy times has `BUSY_ONLY` behind it. */
  readers: string[];
}
/** More of them than this are not listed for anybody to sign, so nobody can say who they are. */
export const MOST_READERS = 200;
export { BUSY_ONLY } from '../../policy/readers.ts';
export const EVERYBODY = 'everybody';

export interface EventDraft {
  title: string;
  start: EventTime;
  end: EventTime;
  location?: string;
  notes?: string;
  attendees: readonly string[];
  /** Text of a rule, or empty: it does not repeat. */
  recurrence?: string;
  /** Both only of an event that is made once more, or put back as it was: as `FoundEvent` has them. */
  reminder?: number | null;
  days?: string;
}
export type EventChanges = Partial<EventDraft>;
/** The event as it was looked at. Nothing is written over another one. */
export interface At {
  id: string;
  version: string;
}
/**
 * What came of a change. `isOurs`: nobody else has had a hand in the event as it is here, so its version is that of this very
 * change. Where a service did not say what it made of it, the event was read after that, and may be that of somebody else.
 */
export interface Wrote<E extends FoundEvent = FoundEvent> {
  event: E;
  isOurs: boolean;
}
/** What came of an answer to an invitation. */
export interface Answered {
  /** The event that was answered, as it stood then. */
  event: FoundEvent;
  /** Where it lies now, when it was moved at that very moment. */
  movedTo?: FoundEvent;
  /** Whether the service has shown the answer in the event. Else it has only taken it. */
  isSeen: boolean;
}
/** What came of a deletion. */
export interface Removed {
  /** The version of what is left of it, for `restore`. Null: nobody can say which of them is that of this deletion. */
  left: string | null;
  /** Whether the service has said or shown that it is gone. Else it has only taken the request. */
  isSeen: boolean;
}
/** `202`: it was taken, and is not done yet. Every other yes to a deletion says that it is done. */
export const ACCEPTED = 202;
export interface Listed {
  events: FoundEvent[];
  /** False: there are more than anybody here reads, or some that nobody can read. */
  all: boolean;
  /** Where a long list goes on. `isClean`: that is all that is missing. */
  more?: { next: string; isClean: boolean };
}
export interface Calendars {
  calendars: CalendarInfo[];
  /** False: the account has more of them than are here. */
  all: boolean;
}

/** One service. Each call gets the credentials of one piece of work and keeps nothing of them. */
export interface CalendarBackend {
  id: 'google' | 'graph' | 'dav';
  /** Whether others can be invited and answered from here (rule 35). */
  invites: boolean;
  /** Whether the owner finds a deleted event again at the service (rule 9). */
  keepsDeleted: boolean;
  vouches: Vouches;
  /** The service takes a number of ours once in each calendar, and not once in the whole account. */
  numbersPerPlace?: boolean;
  calendars(c: Credentials): Promise<Calendars>;
  /** The address of the owner in this account. */
  me(c: Credentials): Promise<string>;
  /**
   * Instances that touch the range, moved ones where they are now and cancelled ones left out. `after`: the `next` of an
   * earlier part of this very list.
   */
  list(c: Credentials, cal: CalendarInfo, r: TimeRange, zone: string, after?: string): Promise<Listed>;
  /** `Gone`, `CalledOff` or `Unreadable` where that is known, and else `not_found` (`became.ts`). */
  get(c: Credentials, cal: CalendarInfo, id: string, zone: string): Promise<FoundEvent>;
  audience(c: Credentials, cal: CalendarInfo): Promise<Seen>;
  /** How many instances of a series still come, counted to `most` and no further. One that nobody can count is `most`. */
  ahead(c: Credentials, cal: CalendarInfo, seriesId: string, from: number, most: number): Promise<number>;
  /** `KnownNumber`: the service has met this key before. */
  create(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string): Promise<Wrote>;
  /** The event with this number, for a service that gives it another id in another calendar. It throws as `get` does. */
  byRef?(c: Credentials, cal: CalendarInfo, ref: string, zone: string): Promise<FoundEvent>;
  /**
   * The event that `create` made with this key, if it lies in this calendar now. It throws as `get` does, and only looks.
   * `since`: no longer ago than this it was made.
   */
  made(
    c: Credentials,
    cal: CalendarInfo,
    d: EventDraft,
    key: string,
    zone: string,
    since?: number,
  ): Promise<FoundEvent>;
  update(c: Credentials, cal: CalendarInfo, at: At, d: EventChanges, zone: string): Promise<Wrote>;
  remove(c: Credentials, cal: CalendarInfo, at: At): Promise<Removed>;
  /** Throws `unsupported` for what this service cannot keep, before anybody is asked. `e`: the event that is changed. */
  check(d: EventChanges, e: FoundEvent | null, start: EventTime): void;
  /** Answers the invitation as it was looked at. One that was moved since is a conflict, and nobody hears anything. */
  respond(
    c: Credentials,
    cal: CalendarInfo,
    at: At,
    r: Response,
    comment: string | undefined,
    zone: string,
  ): Promise<Answered>;
  /**
   * Brings a deleted event back, if it `comesBack`. `d`: as it was read. `left`: what `remove` has said. It may be asked for
   * twice, and does it once.
   */
  restore(
    c: Credentials,
    cal: CalendarInfo,
    id: string,
    d: EventDraft,
    key: string,
    zone: string,
    left: string,
  ): Promise<FoundEvent>;
  /** When these people are busy, as far as they let the owner see it. Null for one who does not. */
  busyOf?(
    c: Credentials,
    addresses: readonly string[],
    r: TimeRange,
  ): Promise<Map<string, TimeRange[] | null>>;
}

/** `accounts.config` of a calendar account, beside `connection`. */
export interface CalendarConfig {
  backend: CalendarBackend['id'];
  address?: string;
  /** Calendars that the owner has left out: neither read nor polled. */
  leftOut?: string[];
}
export type CalendarAccount = Account;
