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
  textIn,
} from '../shared/api-reader.ts';
import { type ApiWriter, ChangedMeanwhile, lookAfter } from '../shared/api-writer.ts';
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
  type Response,
  type Seen,
  type Wrote,
} from './types.ts';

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
  readonly #client: Pick<ApiWriter, 'json' | 'send'>;

  constructor(client: Pick<ApiWriter, 'json' | 'send'>) {
    this.#client = client;
  }

  async calendars(c: Credentials): Promise<Calendars> {
    const { items, all } = await this.#pages(c, `${BASE}/users/me/calendarList`, { maxResults: PAGE });
    const named = items.filter((x) => textIn(x, 'id') !== '');
    const calendars = named
      .filter((x) => x['deleted'] !== true && x['hidden'] !== true)
      .map((x) => {
        const [id, role] = [textIn(x, 'id'), textIn(x, 'accessRole')];
        const [isOwn, writable] = [role === 'owner', role === 'owner' || role === 'writer'];
        // Calendars that Google made have an address of its own; a plain one is that of a person.
        const isPersons = !isOwn && id.includes('@') && !/[.@]calendar\.google\.com$/.test(id);
        return {
          ...{ id, name: textIn(x, 'summaryOverride') || textIn(x, 'summary') || id },
          ...{ timeZone: zoneNamed(textIn(x, 'timeZone')), writable, isDefault: x['primary'] === true },
          ...(isOwn ? {} : { owner: textIn(x, 'dataOwner') || id }),
          ...(isPersons ? { person: id } : {}),
        };
      });
    return { calendars, all: all && named.length === items.length };
  }
  async me(c: Credentials): Promise<string> {
    return textIn(await this.#client.json(c, `${BASE}/users/me/calendarList/primary`), 'id');
  }

  async list(c: Credentials, cal: CalendarInfo, r: TimeRange, zone: string): Promise<Listed> {
    const { items, all } = await this.#pages(c, pathOf(cal, '/events'), {
      ...{ singleEvents: 'true', orderBy: 'startTime', maxResults: PAGE },
      ...{ timeMin: iso(r.start), timeMax: iso(r.end) },
    });
    return readAll(items, all, (x) => eventOf(x, cal, zone));
  }
  async get(c: Credentials, cal: CalendarInfo, id: string, zone: string): Promise<FoundEvent> {
    const event = eventOf(await this.#client.json(c, eventPath(cal, id)), cal, zone);
    if (event === null || event.status === 'cancelled') throw notThere();
    return event;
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
      most,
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
      if (!(e instanceof ProviderRefused && e.status === 409)) throw e;
    }
    // It is there under this very id, so an earlier try of the same has made it.
    const there = await lookAfter('event', () => this.#client.json(c, eventPath(cal, id)));
    if (there['status'] === 'cancelled')
      throw new XinuError('conflict', 'an earlier try has made this very event, and it was deleted since');
    return this.#wrote(c, cal, id, null, zone);
  }
  /** What the service said with the change, or else what a look after it finds. */
  async #wrote(
    ...[c, cal, id, body, zone]: [Credentials, CalendarInfo, string, JsonObject | null, string]
  ): Promise<Wrote> {
    const event = written(body, cal, zone);
    if (event !== null) return { event, isOurs: true };
    return { event: await lookAfter('event', () => this.get(c, cal, id, zone)), isOurs: false };
  }
  async made(c: Credentials, cal: CalendarInfo, _d: EventDraft, key: string, zone: string) {
    try {
      const event = eventOf(await this.#client.json(c, eventPath(cal, idFrom(key))), cal, zone);
      // It was made, and somebody has deleted it since.
      return event === null || event.status === 'cancelled' ? 'unknown' : event;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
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
  async remove(c: Credentials, cal: CalendarInfo, at: At): Promise<string> {
    const now = await this.#asLooked(c, cal, at);
    await this.#client.send(c, 'DELETE', eventPath(cal, at.id), {
      query: { sendUpdates: tells(listIn(now, 'attendees'), {}) ? 'all' : 'none' },
      version: at.version,
    });
    // It keeps the whole of it, and nobody can change what is deleted.
    return '';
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
    return { event: written(body, cal, zone) ?? before };
  }

  /** It keeps every rule as it is written, and the days that were taken out of a series too, at the times that they had. */
  check(d: EventChanges, e: FoundEvent | null): void {
    if (e?.fixedDays === true && d.start !== undefined && !isSameClock(d.start, e.start))
      throw new XinuError(
        'unsupported',
        'single days were taken out of this series or put into it, so its time is changed in Google Calendar',
      );
  }
  async restore(c: Credentials, cal: CalendarInfo, id: string, _d: EventDraft, _key: string, zone: string) {
    const gone = await this.#client.json(c, eventPath(cal, id));
    // It is there again, whoever brought it back.
    if (gone['status'] !== 'cancelled') return this.get(c, cal, id, zone);
    // Somebody was invited before it went. They would find it in their calendars again, and nobody has agreed to that.
    if (listIn(gone, 'attendees').some((a) => a['self'] !== true)) throw new ChangedMeanwhile('event');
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
        if (one === undefined || !Array.isArray(one['busy']) || listIn(one, 'errors').length > 0)
          return [a, null] as const;
        const busy = listIn(one, 'busy').map((b) => ({
          ...{ start: Date.parse(textIn(b, 'start')), end: Date.parse(textIn(b, 'end')) },
        }));
        return [a, busy.some((b) => Number.isNaN(b.end - b.start)) ? null : busy] as const;
      }),
    );
  }

  /** The event as it is now, if it is still the one that was looked at. */
  async #asLooked(c: Credentials, cal: CalendarInfo, at: At): Promise<JsonObject> {
    const now = await this.#client.json(c, eventPath(cal, at.id));
    if (now['status'] === 'cancelled') throw notThere();
    if (textIn(now, 'etag') !== at.version) throw new ChangedMeanwhile('event');
    return now;
  }
  async #pages(
    c: Credentials,
    path: string,
    query: Record<string, string | number>,
    most = Infinity,
  ): Promise<{ items: JsonObject[]; all: boolean }> {
    const items: JsonObject[] = [];
    let isWhole = true;
    let pageToken = '';
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const page = await this.#client.json(c, path, {
        ...query,
        ...(pageToken === '' ? {} : { pageToken }),
      });
      const got = pageIn(page, 'items', { mayLack: true });
      items.push(...got.items);
      isWhole &&= got.isWhole;
      pageToken = textIn(page, 'nextPageToken');
      if (pageToken === '' || items.length >= most) return { items, all: isWhole };
    }
    return { items, all: false };
  }
}

/** Whether somebody else hears of it: whoever is invited now, or will be. */
const tells = (there: readonly JsonObject[], d: EventChanges): boolean =>
  there.some((a) => a['self'] !== true) || (d.attendees?.length ?? 0) > 0;

// -- What a service says

/** `false` where one of them is nothing that anybody here can read: it hides no other. */
export function readAll(
  items: readonly JsonObject[],
  all: boolean,
  read: (x: JsonObject) => FoundEvent | null,
): Listed {
  const listed: Listed = { events: [], all };
  for (const x of items) {
    let event: FoundEvent | null = null;
    try {
      event = read(x);
    } catch {
      // It counts below. What was wrong with it is text of somebody else, and stands in no log.
    }
    if (event === null) listed.all = false;
    else if (event.status !== 'cancelled') listed.events.push(event);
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

function timeIn(o: JsonObject | undefined, zone: string): EventTime | null {
  const [date, dateTime] = [textIn(o, 'date'), textIn(o, 'dateTime')];
  if (date !== '') return { kind: 'all_day', date };
  if (dateTime === '') return null;
  const timeZone = zoneNamed(textIn(o, 'timeZone') || zone) ?? zone;
  return timedAt(instantIn(dateTime, 'dateTime'), timeZone);
}
function eventOf(x: JsonObject, cal: CalendarInfo, owners: string): FoundEvent | null {
  const zone = cal.timeZone ?? owners;
  const [s, e] = [objectIn(x, 'start'), objectIn(x, 'end')];
  const [start, end] = [timeIn(s, zone), timeIn(e, zone)];
  const id = textIn(x, 'id');
  if (start === null || end === null || id === '') return null;
  const at = (t: EventTime, o: JsonObject | undefined): number =>
    t.kind === 'timed' ? instantIn(textIn(o, 'dateTime'), 'dateTime') : midnightOf(t.date, zone);
  const organiser = objectIn(x, 'organizer');
  // A room is booked with the event and is nobody.
  const guests = listIn(x, 'attendees').filter((a) => a['resource'] !== true);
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
  return {
    ...{ id, seriesId: textIn(x, 'recurringEventId') || (lines.length === 0 ? null : id) },
    ...{ version: textIn(x, 'etag'), title: textIn(x, 'summary') },
    ...{ start, end, startUtc: at(start, s), endUtc: at(end, e) },
    ...optional('location', textIn(x, 'location')),
    ...optional('notes', textIn(x, 'description')),
    ...optional('organiser', textIn(organiser, 'email')),
    isMine: organiser === undefined || organiser['self'] === true,
    attendees,
    // Whoever called the meeting can keep the list to themselves.
    attendeesKnown:
      x['attendeesOmitted'] !== true &&
      attendees.length === guests.length &&
      (x['guestsCanSeeOtherGuests'] !== false || organiser?.['self'] === true),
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
