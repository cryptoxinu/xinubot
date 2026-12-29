import { createHash } from 'node:crypto';
import type { Json, JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import {
  type Provider,
  ProviderRefused,
  type Refusal,
  isObject,
  listIn,
  objectIn,
  pageIn,
  recordsIn,
  textIn,
} from '../shared/api-reader.ts';
import { type ApiWriter, ChangedMeanwhile, lookAfter, sameVersion } from '../shared/api-writer.ts';
import { batchesOf } from './batches.ts';
import { Gone, KnownNumber, readable } from './became.ts';
import { finer } from './clock.ts';
import { isLater } from './like.ts';
import { NOBODY_SAYS, ofOwner, seenBy, tellsNobody } from './seen.ts';
import {
  type EventTime,
  type TimeRange,
  instantIn,
  isSameClock,
  midnightOf,
  timedAt,
  utcOf,
  zoneNamed,
} from './time.ts';
import {
  ACCEPTED,
  type Answered,
  type At,
  type Attendee,
  BUSY_ONLY,
  type CalendarBackend,
  type CalendarInfo,
  type Calendars,
  EVERYBODY,
  type EventChanges,
  type EventDraft,
  type FoundEvent,
  type Listed,
  type Removed,
  type Response,
  type Seen,
  type Wrote,
} from './types.ts';
import { requireSameDays } from './recurrence.ts';
import { type Whose, isCalledByOwner, whoseIs } from './whose.ts';

// The Calendar API of Google, version 3, as Google publishes it.

const BASE = '/calendar/v3';
const PAGE = 250;
/** Of one calendar in one look. A range with more is told as one that was not read whole. */
const MOST_PAGES = 10;

export const GOOGLE_CALENDAR: Provider = {
  origin: 'https://www.googleapis.com',
  headers: {},
  codesIn(body) {
    const error = objectIn(isObject(body) ? body : undefined, 'error');
    const reasons = [...listIn(error, 'errors'), ...listIn(error, 'details')].map((e) => textIn(e, 'reason'));
    return [textIn(error, 'status'), ...reasons].filter(Boolean).map((c) => c.toLowerCase());
  },
  meaning({ status, codes }: Refusal) {
    const has = (code: RegExp): boolean => codes.some((c) => code.test(c));
    if (status === 403 && has(/ratelimitexceeded|rate_limit_exceeded|quotaexceeded|resource_exhausted/))
      return { again: true };
    // The owner's own project has not switched the program of the calendar on.
    if (status === 403 && has(/accessnotconfigured|service_disabled/)) return { reason: 'setup_incomplete' };
    if (status === 403 && has(/domainpolicy/)) return { reason: 'admin_must_approve' };
    // It may do what it asked for, only not with this one event or calendar.
    if (status === 403 && has(/forbidden|requiredaccesslevel|cannotchangeorganizer/) && !has(/insufficient/))
      return null;
    // One that was deleted keeps its id for a while.
    return status === 410 ? { code: 'not_found' } : null;
  },
};

const ANSWERS: Readonly<Record<string, Attendee['response']>> = {
  ...{ accepted: 'accepted', declined: 'declined', tentative: 'tentative', needsAction: 'none' },
};
/** Kinds of event that say something of a day and take no time of it. */
const TAKES_NONE = new Set(['birthday', 'workingLocation']);
/**
 * Whose a calendar is. The right of an `owner` is one that anybody can give away with theirs, so it is no proof. The usual
 * calendar is the owner's own. Another one has a number that Google made and says to whom it belongs, and one that is called
 * by a plain address is the usual calendar of that person.
 */
function whoseIn(x: JsonObject, me: string): Whose {
  const [id, owner] = [textIn(x, 'id'), textIn(x, 'dataOwner')];
  if (x['primary'] === true) return whoseIs({ isOwners: true, owner: '', isOnePersons: false });
  if (id.includes('@') && !/[.@]calendar\.google\.com$/.test(id))
    return whoseIs({ isOwners: false, owner: id, isOnePersons: true });
  const isMine = me !== '' && owner.toLowerCase() === me.toLowerCase();
  // Without a word of it: whoever may manage it can be the one who made it, and nobody else is.
  const isUnsaid = owner === '' && textIn(x, 'accessRole') === 'owner';
  return whoseIs({ isOwners: isUnsaid ? null : isMine, owner: owner || id, isOnePersons: false });
}
const pathOf = (cal: CalendarInfo, rest = ''): string =>
  `${BASE}/calendars/${encodeURIComponent(cal.id)}${rest}`;
/** Ids of events have a form of their own at Google; one that a model made up leads nowhere else. */
function eventPath(cal: CalendarInfo, id: string, rest = ''): string {
  if (!/^[\w@.-]{1,1100}$/.test(id) || /^\.+$/.test(id)) throw notThere();
  return pathOf(cal, `/events/${encodeURIComponent(id)}${rest}`);
}
const notThere = (): XinuError => new XinuError('not_found', 'there is no such event in this account');
const iso = (at: number): string => new Date(at).toISOString();
/** Of the letters that Google takes for an id, and always the same for one action. */
export const idFrom = (key: string): string => createHash('sha256').update(`event ${key}`).digest('hex');

export class GoogleCalendar implements CalendarBackend {
  readonly id = 'google';
  readonly invites = true;
  readonly keepsDeleted = true;
  /** Whoever calls a meeting can write down an answer for each guest, and Google hands it on as theirs. */
  readonly vouches = { caller: true, answer: false };
  readonly #client: Pick<ApiWriter, 'json' | 'send'>;

  constructor(client: Pick<ApiWriter, 'json' | 'send'>) {
    this.#client = client;
  }

  async calendars(c: Credentials): Promise<Calendars> {
    const { items, all } = await this.#pages(c, `${BASE}/users/me/calendarList`, { maxResults: PAGE });
    const named = items.filter((x) => textIn(x, 'id') !== '');
    const usual = named.find((x) => x['primary'] === true);
    const isAsked = usual === undefined && named.some((x) => textIn(x, 'dataOwner') !== '');
    const me = isAsked ? await this.me(c) : textIn(usual ?? {}, 'id');
    const calendars = named
      .filter((x) => x['deleted'] !== true && x['hidden'] !== true)
      .map((x) => ({
        ...{
          id: textIn(x, 'id'),
          name: textIn(x, 'summaryOverride') || textIn(x, 'summary') || textIn(x, 'id'),
        },
        ...{ timeZone: zoneNamed(textIn(x, 'timeZone')), isDefault: x['primary'] === true },
        writable: ['owner', 'writer'].includes(textIn(x, 'accessRole')),
        ...whoseIn(x, me),
      }));
    return { calendars, all: all && named.length === items.length };
  }
  async me(c: Credentials): Promise<string> {
    return textIn(await this.#client.json(c, `${BASE}/users/me/calendarList/primary`), 'id');
  }

  async list(
    ...[c, cal, r, zone, after]: [Credentials, CalendarInfo, TimeRange, string, string?]
  ): Promise<Listed> {
    const query = {
      ...{ singleEvents: 'true', orderBy: 'startTime', maxResults: PAGE },
      ...{ timeMin: iso(r.start), timeMax: iso(r.end) },
    };
    const pages = await this.#pages(c, pathOf(cal, '/events'), query, { after });
    return readAll(pages, (x) => eventOf(x, cal, zone), c.signal);
  }
  async get(c: Credentials, cal: CalendarInfo, id: string, zone: string): Promise<FoundEvent> {
    const x = await this.#client.json(c, eventPath(cal, id));
    // Of one that was deleted, or put into another calendar, it says no more than this.
    if (x['status'] === 'cancelled') throw new Gone();
    return readable(() => eventOf(x, cal, zone));
  }

  async audience(c: Credentials, cal: CalendarInfo): Promise<Seen> {
    if (cal.owner !== undefined) return ofOwner(cal.owner);
    let rules: JsonObject[];
    try {
      const read = await this.#pages(c, pathOf(cal, '/acl'), { maxResults: PAGE });
      if (!read.all) return NOBODY_SAYS;
      rules = read.items;
    } catch (e) {
      // The owner may have left this one box empty at Google, and then nobody can say.
      if (tellsNobody(e)) return NOBODY_SAYS;
      throw e;
    }
    const me = cal.isDefault ? cal.id : await this.me(c);
    const others = rules.flatMap((x) => {
      const scope = objectIn(x, 'scope');
      const [type, value, role] = [
        textIn(scope, 'type'),
        textIn(scope, 'value').toLowerCase(),
        textIn(x, 'role'),
      ];
      const isMe = type === 'user' && [me, cal.id].some((own) => own.toLowerCase() === value);
      if (role === 'none' || isMe) return [];
      const who =
        type === 'default' ? EVERYBODY : type === 'domain' ? `everybody at ${value}` : value || 'somebody';
      return [role === 'freeBusyReader' ? `${who}${BUSY_ONLY}` : who];
    });
    // A list without the owner is no list of who can see it.
    return rules.length === 0 ? NOBODY_SAYS : seenBy(others);
  }

  async ahead(c: Credentials, cal: CalendarInfo, seriesId: string, from: number, most: number) {
    // A page may hold fewer than were asked for and still not be the last one.
    const { items, all } = await this.#pages(
      c,
      eventPath(cal, seriesId, '/instances'),
      { timeMin: iso(from), maxResults: most, fields: 'items(id),nextPageToken' },
      { most },
    );
    return all ? Math.min(most, items.length) : most;
  }

  async create(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string) {
    const id = idFrom(key);
    try {
      const { body } = await this.#client.send(c, 'POST', pathOf(cal, '/events'), {
        query: { sendUpdates: d.attendees.length === 0 ? 'none' : 'all' },
        body: { id, ...bodyOf(d, []) },
      });
      return await this.#wrote(c, cal, id, body, zone);
    } catch (e) {
      // It has this very id, so an earlier try of the same has made it.
      throw e instanceof ProviderRefused && e.status === 409 ? new KnownNumber() : e;
    }
  }
  /** What the service said with the change, or else what a look after it finds. */
  async #wrote(
    ...[c, cal, id, body, zone]: [Credentials, CalendarInfo, string, JsonObject | null, string]
  ): Promise<Wrote> {
    const event = written(body, cal, zone);
    if (event !== null) return { event, isOurs: event.version !== '' };
    return { event: await lookAfter('event', () => this.get(c, cal, id, zone)), isOurs: false };
  }
  made(c: Credentials, cal: CalendarInfo, _d: EventDraft, key: string, zone: string): Promise<FoundEvent> {
    return this.get(c, cal, idFrom(key), zone);
  }

  async update(c: Credentials, cal: CalendarInfo, at: At, d: EventChanges, zone: string) {
    const now = await this.#asLooked(c, cal, at);
    const there = listIn(now, 'attendees');
    const { body } = await this.#client.send(c, 'PATCH', eventPath(cal, at.id), {
      query: { sendUpdates: tells(there, d) ? 'all' : 'none' },
      ...{ body: bodyOf(d, there, now), version: at.version },
    });
    return this.#wrote(c, cal, at.id, body, zone);
  }
  async remove(c: Credentials, cal: CalendarInfo, at: At): Promise<Removed> {
    const now = await this.#asLooked(c, cal, at);
    const { status } = await this.#client.send(c, 'DELETE', eventPath(cal, at.id), {
      query: { sendUpdates: tells(listIn(now, 'attendees'), {}) ? 'all' : 'none' },
      version: at.version,
    });
    // It keeps the whole of it, and nobody can change what is deleted.
    return status === ACCEPTED ? { left: null, isSeen: false } : { left: '', isSeen: true };
  }
  async respond(
    c: Credentials,
    cal: CalendarInfo,
    at: At,
    r: Response,
    comment: string | undefined,
    zone: string,
  ): Promise<Answered> {
    const now = await this.#asLooked(c, cal, at);
    const before = eventOf(now, cal, zone);
    const there = listIn(now, 'attendees');
    if (before === null || !there.some((a) => a['self'] === true))
      throw new XinuError('conflict', 'the owner is not invited to this event');
    const attendees = there.map((a) =>
      a['self'] === true ? { ...a, responseStatus: r, ...(comment === undefined ? {} : { comment }) } : a,
    );
    // It holds only for the event as the owner saw it, so nothing can be moved between the look and the answer.
    const { body } = await this.#client.send(c, 'PATCH', eventPath(cal, at.id), {
      ...{ query: { sendUpdates: 'all' }, body: { attendees }, version: at.version },
    });
    const after = written(body, cal, zone);
    const isSeen =
      after !== null && after.id === at.id && isLater(after, at.version) && after.myResponse === r;
    return { event: after ?? before, isSeen };
  }

  /** It keeps every rule as it is written, and the days that were taken out of a series too, at the times that they had. */
  check(d: EventChanges, e: FoundEvent | null): void {
    if (e?.fixedDays === true && d.start !== undefined && !isSameClock(d.start, e.start))
      throw new XinuError(
        'unsupported',
        'single days were taken out of this series or put into it, so its time is changed in Google Calendar',
      );
    requireSameDays(d, e);
  }
  async restore(c: Credentials, cal: CalendarInfo, id: string, _d: EventDraft, _key: string, zone: string) {
    const gone = await this.#client.json(c, eventPath(cal, id));
    // It is there again, whoever brought it back.
    if (gone['status'] !== 'cancelled') return readable(() => eventOf(gone, cal, zone));
    // Somebody was invited before it went. They would find it in their calendars again, and nobody has agreed to that.
    if (recordsIn(gone, 'attendees')?.every((a) => a['self'] === true) !== true)
      throw new ChangedMeanwhile('event');
    await this.#client.send(c, 'PATCH', eventPath(cal, id), {
      ...{ query: { sendUpdates: 'none' }, body: { status: 'confirmed' }, version: textIn(gone, 'etag') },
    });
    return lookAfter('event', () => this.get(c, cal, id, zone));
  }

  async busyOf(c: Credentials, addresses: readonly string[], r: TimeRange) {
    const { body } = await this.#client.send(c, 'POST', `${BASE}/freeBusy`, {
      body: {
        ...{ timeMin: iso(r.start), timeMax: iso(r.end), timeZone: 'UTC' },
        items: addresses.map((id) => ({ id })),
      },
    });
    const calendars = objectIn(body ?? {}, 'calendars');
    return new Map(
      addresses.map((a) => {
        const one = objectIn(calendars, a);
        const said = pageIn(one ?? {}, 'busy');
        if (!said.isWhole || recordsIn(one ?? {}, 'errors')?.length !== 0) return [a, null] as const;
        const busy = said.items.map((b) => ({
          ...{ start: Date.parse(textIn(b, 'start')), end: Date.parse(textIn(b, 'end')) },
        }));
        return [a, busy.some((b) => Number.isNaN(b.end - b.start)) ? null : busy] as const;
      }),
    );
  }

  /** The event as it is now, if it is still the one that was looked at. */
  async #asLooked(c: Credentials, cal: CalendarInfo, at: At): Promise<JsonObject> {
    const now = await this.#client.json(c, eventPath(cal, at.id));
    if (now['status'] === 'cancelled') throw new Gone();
    sameVersion('event', textIn(now, 'etag'), at.version);
    return now;
  }
  async #pages(
    c: Credentials,
    path: string,
    query: Record<string, string | number>,
    { most = Infinity, after = '' }: { most?: number; after?: string | undefined } = {},
  ): Promise<Pages> {
    const items: JsonObject[] = [];
    let isClean = true;
    let pageToken = after;
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const page = await this.#client.json(c, path, {
        ...query,
        ...(pageToken === '' ? {} : { pageToken }),
      });
      const got = pageIn(page, 'items', { mayLack: true, next: 'nextPageToken' });
      items.push(...got.items);
      isClean &&= got.isWhole;
      // One that leads to itself leads nowhere.
      if (got.next !== '' && got.next === pageToken) return { items, all: false, next: '', isClean: false };
      pageToken = got.next;
      if (pageToken === '' || items.length >= most) return { items, all: isClean, next: '', isClean };
    }
    return { items, all: false, next: pageToken, isClean };
  }
}

/** Whether somebody else hears of it: whoever is invited now, or will be. */
const tells = (there: readonly JsonObject[], d: EventChanges): boolean =>
  there.some((a) => a['self'] !== true) || (d.attendees?.length ?? 0) > 0;

// -- What a service says

/** What came of asking for page after page. `next`: where it goes on, when it was not read to its end. */
export interface Pages {
  items: JsonObject[];
  all: boolean;
  next: string;
  /** Nothing is missing of what was read. */
  isClean: boolean;
}
/** `all` is false where one of them is nothing that anybody here can read: it hides no other. */
export async function readAll(
  { items, all, next, isClean }: Pages,
  read: (x: JsonObject) => FoundEvent | null,
  signal?: AbortSignal,
): Promise<Listed> {
  const listed: Listed = { events: [], all, ...(next === '' ? {} : { more: { next, isClean } }) };
  for await (const batch of batchesOf(items, signal))
    for (const x of batch) {
      let event: FoundEvent | null = null;
      try {
        event = read(x);
      } catch {
        // It counts below. What was wrong with it is text of somebody else, and stands in no log.
      }
      if (event === null) {
        listed.all = false;
        if (listed.more !== undefined) listed.more.isClean = false;
      } else if (event.status !== 'cancelled') listed.events.push(event);
    }
  return listed;
}
/** What came back with a change that was made. Null: it is not to be read, which says nothing against the change. */
function written(body: JsonObject | null, cal: CalendarInfo, zone: string): FoundEvent | null {
  try {
    return eventOf(body ?? {}, cal, zone);
  } catch {
    return null;
  }
}

function timeIn(o: JsonObject | undefined, zone: string): { time: EventTime; utc: number } | null {
  const [date, dateTime] = [textIn(o, 'date'), textIn(o, 'dateTime')];
  if (date !== '') return { time: { kind: 'all_day', date }, utc: midnightOf(date, zone) };
  if (dateTime === '') return null;
  // The calendar's zone (or the owner's) was checked once for the whole list.
  const named = textIn(o, 'timeZone');
  const timeZone = named === '' || named === zone ? zone : (zoneNamed(named) ?? zone);
  const utc = instantIn(dateTime, 'dateTime');
  return { time: timedAt(utc, timeZone), utc };
}
function eventOf(x: JsonObject, cal: CalendarInfo, owners: string): FoundEvent | null {
  const zone = cal.timeZone ?? owners;
  const s = timeIn(objectIn(x, 'start'), zone);
  const e = timeIn(objectIn(x, 'end'), zone);
  const id = textIn(x, 'id');
  if (s === null || e === null || id === '') return null;
  const { time: start, utc: startUtc } = s;
  const { time: end, utc: endUtc } = e;
  const organiser = objectIn(x, 'organizer');
  const caller = organiser === undefined ? null : organiser['self'] === true ? 'owner' : 'other';
  // A room is booked with the event and is nobody.
  const invited = recordsIn(x, 'attendees');
  const guests = (invited ?? []).filter((a) => a['resource'] !== true);
  // Of a list that is left out, or that nobody can read, nobody knows that it is empty.
  const isListed = invited !== null && x['attendeesOmitted'] !== true;
  const attendees = guests
    .filter((a) => textIn(a, 'email') !== '')
    .map((a) => ({
      ...{ address: textIn(a, 'email'), response: ANSWERS[textIn(a, 'responseStatus')] ?? 'none' },
      ...(textIn(a, 'displayName') === '' ? {} : { name: textIn(a, 'displayName') }),
      ...(a['self'] === true ? { isMe: true as const } : {}),
    }));
  const me = attendees.find((a) => a.isMe === true);
  const lines = ruleLines(x);
  const rule = lines.find((l) => /^RRULE:/i.test(l));
  const status = textIn(x, 'status');
  const richer = finer(startUtc, endUtc);
  return {
    ...{ id, seriesId: textIn(x, 'recurringEventId') || (lines.length === 0 ? null : id) },
    ...{ version: textIn(x, 'etag'), title: textIn(x, 'summary'), start, end, startUtc, endUtc },
    ...(richer.length === 0 ? {} : { richer }),
    ...optional('location', textIn(x, 'location')),
    ...optional('notes', textIn(x, 'description')),
    ...optional('organiser', textIn(organiser, 'email')),
    isMine: isCalledByOwner(caller, isListed ? guests.length : Infinity),
    attendees,
    // Whoever called the meeting can keep the list to themselves.
    ...(Array.isArray(x['attendees']) ? {} : { attendeesAbsent: true as const }),
    attendeesKnown:
      isListed &&
      attendees.length === guests.length &&
      (x['guestsCanSeeOtherGuests'] !== false || caller === 'owner'),
    rooms: listIn(x, 'attendees')
      .filter((a) => a['resource'] === true)
      .map((a) => textIn(a, 'displayName') || textIn(a, 'email')),
    ...(me === undefined ? {} : { myResponse: me.response }),
    ...optional('recurrence', rule ?? ''),
    status: status === 'tentative' || status === 'cancelled' ? status : 'confirmed',
    // It keeps what was deleted, with all that belongs to it. Only that it was not certain yet is lost on the way.
    ...(status === 'tentative' ? {} : { comesBack: true as const }),
    ...(lines.some((l) => !/^RRULE:/i.test(l)) ? { fixedDays: true as const } : {}),
    isFree: x['transparency'] === 'transparent' || TAKES_NONE.has(textIn(x, 'eventType')),
    ...(objectIn(x, 'conferenceData') === undefined ? {} : { isOnline: true as const }),
    ...(listIn(x, 'attachments').length === 0 ? {} : { holdsFiles: true as const }),
  };
}
const ruleLines = (x: JsonObject): string[] =>
  (Array.isArray(x['recurrence']) ? x['recurrence'] : []).filter((l) => typeof l === 'string');
export const optional = <K extends string>(k: K, v: string): Partial<Record<K, string>> =>
  v === '' ? {} : ({ [k]: v } as Partial<Record<K, string>>);

// -- What Google is told

/** The other way of saying a time is taken out, for a change of one event is laid over what is there. */
const timeOf = (t: EventTime): JsonObject =>
  t.kind === 'timed'
    ? { dateTime: `${t.at}:00${offsetOf(t)}`, timeZone: t.timeZone, date: null }
    : { date: t.date, dateTime: null, timeZone: null };
/** Of a time that comes twice, the later one is told by its offset. */
const offsetOf = (t: EventTime): string =>
  t.kind === 'timed' && t.second === true
    ? Temporal.Instant.fromEpochMilliseconds(utcOf(t, 'UTC')).toZonedDateTimeISO(t.timeZone).offset
    : '';
const plainTime = (t: EventTime): JsonObject =>
  Object.fromEntries(Object.entries(timeOf(t)).filter(([, v]) => v !== null));

function bodyOf(d: EventChanges, there: readonly JsonObject[], now?: JsonObject): JsonObject {
  const time = now === undefined ? plainTime : timeOf;
  const rest = now === undefined ? [] : ruleLines(now).filter((l) => !/^RRULE:/i.test(l));
  const attendees: Json[] | undefined = d.attendees?.map(
    // Whoever is invited already keeps their answer.
    (email) => there.find((a) => textIn(a, 'email').toLowerCase() === email.toLowerCase()) ?? { email },
  );
  const rooms = there.filter((a) => a['resource'] === true || a['self'] === true);
  return {
    ...(d.title === undefined ? {} : { summary: d.title }),
    ...(d.start === undefined ? {} : { start: time(d.start) }),
    ...(d.end === undefined ? {} : { end: time(d.end) }),
    ...(d.location === undefined ? {} : { location: d.location }),
    ...(d.notes === undefined ? {} : { description: d.notes }),
    ...(attendees === undefined || (now === undefined && attendees.length === 0)
      ? {}
      : { attendees: [...attendees, ...rooms.filter((x) => !attendees.includes(x))] }),
    ...(d.recurrence === undefined || (now === undefined && d.recurrence === '')
      ? {}
      : { recurrence: d.recurrence === '' ? null : [d.recurrence, ...rest] }),
  };
}
