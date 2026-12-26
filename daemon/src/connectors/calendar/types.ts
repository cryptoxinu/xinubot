import type { Account, Credentials } from '../../connections/types.ts';
import type { EventTime, TimeRange } from './time.ts';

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
  /** Of the event itself; `writable` says nothing of it. */
  version: string;
  title: string;
  start: EventTime;
  end: EventTime;
  startUtc: number;
  endUtc: number;
  location?: string;
  notes?: string;
  organiser?: string;
  /** The owner called this meeting, so a change of it goes to everybody who was invited. */
  isMine: boolean;
  attendees: Attendee[];
  /** False: the service holds more of them than it says, or none may be read. */
  attendeesKnown: boolean;
  myResponse?: Response | 'none';
  /** Of the event that a series is made of. */
  recurrence?: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  /** It takes no time: it is shown as free, or it is a birthday or a place of work. */
  isFree: boolean;
  /** A meeting with an address to join, which the service keeps in the text of the event. */
  isOnline?: true;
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
  /** It is the calendar of one other person: it says when they are busy, and nothing of the owner. */
  person?: string;
  /** Changes whenever anything in it does. A service that has none is read anew each time. */
  stamp?: string;
}
/** Who can see a calendar beside the owner. `unknown` when the service cannot say (rule S1). */
export type StoreAudience = 'own' | 'others' | 'unknown';

export interface EventDraft {
  title: string;
  start: EventTime;
  end: EventTime;
  location?: string;
  notes?: string;
  attendees: readonly string[];
  /** Text of a rule, or empty: it does not repeat. */
  recurrence?: string;
}
export type EventChanges = Partial<EventDraft>;
/** The event as it was looked at. Nothing is written over another one. */
export interface At {
  id: string;
  version: string;
}
export interface Listed {
  events: FoundEvent[];
  /** False: there are more than anybody here reads. */
  all: boolean;
}

/** One service. Each call gets the credentials of one piece of work and keeps nothing of them. */
export interface CalendarBackend {
  id: 'google' | 'graph' | 'dav';
  /** Whether others can be invited and answered from here (rule 35). */
  invites: boolean;
  /** Whether the owner finds a deleted event again at the service (rule 9). */
  keepsDeleted: boolean;
  calendars(c: Credentials): Promise<CalendarInfo[]>;
  /** The address of the owner in this account. */
  me(c: Credentials): Promise<string>;
  /** Instances that touch the range, moved ones where they are now and cancelled ones left out. */
  list(c: Credentials, cal: CalendarInfo, r: TimeRange, zone: string): Promise<Listed>;
  /** `not_found` for one that is not there or was cancelled. */
  get(c: Credentials, cal: CalendarInfo, id: string, zone: string): Promise<FoundEvent>;
  audience(c: Credentials, cal: CalendarInfo): Promise<StoreAudience>;
  /** How many instances of a series still come, counted to `most` and no further. */
  ahead(c: Credentials, cal: CalendarInfo, seriesId: string, from: number, most: number): Promise<number>;
  create(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string): Promise<FoundEvent>;
  /** The event that `create` made with this key, or null. It only looks. */
  made(
    c: Credentials,
    cal: CalendarInfo,
    d: EventDraft,
    key: string,
    zone: string,
  ): Promise<FoundEvent | null>;
  update(c: Credentials, cal: CalendarInfo, at: At, d: EventChanges, zone: string): Promise<FoundEvent>;
  remove(c: Credentials, cal: CalendarInfo, at: At): Promise<void>;
  /** Throws `unsupported` for what this service cannot keep, before anybody is asked. `e`: the event that is changed. */
  check(d: EventChanges, e: FoundEvent | null, start: EventTime): void;
  respond(c: Credentials, cal: CalendarInfo, id: string, r: Response, comment?: string): Promise<void>;
  /** Whether `restore` brings this event back as it was, with its place in a series and everybody in it. */
  canRestore(e: Pick<FoundEvent, 'seriesId' | 'isOnline' | 'recurrence'>): boolean;
  /** Brings a deleted event back. `d`: as it was read, for a service that has to make it anew. It may come twice. */
  restore(
    c: Credentials,
    cal: CalendarInfo,
    id: string,
    d: EventDraft,
    key: string,
    zone: string,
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
