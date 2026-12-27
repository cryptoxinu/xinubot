import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import {
  type Provider,
  ProviderRefused,
  type Refusal,
  idIn,
  isObject,
  listIn,
  objectIn,
  pageIn,
  recordsIn,
  textIn,
} from '../shared/api-reader.ts';
import { type ApiWriter, NotShown, lookAfter, sameVersion } from '../shared/api-writer.ts';
import { CalledOff, KnownNumber, Unreadable, readable } from './became.ts';
import { daysOf, finer } from './clock.ts';
import { type Pages, optional, readAll } from './google.ts';
import { countOf, graphRule, parseRule, ruleOfGraph, ruleText } from './recurrence.ts';
import { NOBODY_SAYS, ofOwner, seenBy, tellsNobody } from './seen.ts';
import {
  type EventTime,
  type TimeRange,
  dayAfter,
  dayIn,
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
  type EventChanges,
  type EventDraft,
  type FoundEvent,
  type Listed,
  type Removed,
  type Response,
  type Seen,
} from './types.ts';
import { whoseIs } from './whose.ts';

// The calendars of Microsoft Graph 1.0 as Microsoft publishes them, for work accounts and personal ones alike.

const ME = '/v1.0/me';
const PAGE = 200;
const MOST_PAGES = 12;
const DAY_MS = 24 * 60 * 60_000;
/** How far ahead the instances of a series are counted. Microsoft wants an end. */
const AHEAD_MS = 5 * 366 * DAY_MS;
/** Of one series, to find out when it ends. One with more is not counted. */
const MOST_COUNTED = 2000;
const FIELDS = [
  ...['id', 'seriesMasterId', 'type', 'subject', 'body', 'start', 'end', 'isAllDay', 'originalStartTimeZone'],
  ...['originalEndTimeZone', 'location', 'organizer', 'isOrganizer', 'attendees', 'responseStatus', 'showAs'],
  ...['isCancelled', 'recurrence', 'transactionId', 'isOnlineMeeting', 'hideAttendees'],
  ...['hasAttachments', 'sensitivity', 'importance', 'categories', 'isReminderOn'],
  'reminderMinutesBeforeStart',
].join(',');

export const GRAPH_CALENDAR: Provider = {
  origin: 'https://graph.microsoft.com',
  // Without the first, an event gets another id when it is moved to another calendar.
  headers: {
    prefer: 'IdType="ImmutableId", outlook.timezone="UTC", outlook.body-content-type="text"',
  },
  codesIn(body) {
    const error = objectIn(isObject(body) ? body : undefined, 'error');
    const inner = objectIn(error, 'innerError') ?? objectIn(error, 'innererror');
    return [textIn(error, 'code'), textIn(inner, 'code')].filter(Boolean).map((c) => c.toLowerCase());
  },
  meaning({ status, codes }: Refusal) {
    const has = (code: RegExp): boolean => codes.some((c) => code.test(c));
    if (has(/mailboxnotenabledforrestapi|mailboxnothostedinexchangeonline/))
      return { reason: 'not_supported' };
    if (status === 403 && has(/accesspolicy|conditionalaccess/)) return { reason: 'admin_must_approve' };
    if (has(/invalididmalformed|iteminvalid|itemnotfound|folderdoesnotexist/)) return { code: 'not_found' };
    if (has(/mailboxconcurrency|applicationthrottled|toomanyrequests/)) return { again: true };
    return null;
  },
};

const ANSWERS: Readonly<Record<string, Attendee['response']>> = {
  ...{ accepted: 'accepted', organizer: 'accepted', declined: 'declined', tentativelyAccepted: 'tentative' },
};
const ACTS: Readonly<Record<Response, string>> = {
  ...{ accepted: 'accept', declined: 'decline', tentative: 'tentativelyAccept' },
};
const notThere = (): XinuError => new XinuError('not_found', 'there is no such event in this account');
const calendarPath = (cal: CalendarInfo, rest: string): string =>
  `${ME}/calendars/${idIn(cal.id, 'calendar')}${rest}`;
/**
 * Below its own calendar and never below the account: there an id leads to an event of any calendar, and what was looked at
 * in a private one could then be changed in one that others see.
 */
const eventPath = (cal: CalendarInfo, id: string, rest = ''): string =>
  calendarPath(cal, `/events/${idIn(id, 'event')}${rest}`);
const iso = (at: number): string => new Date(at).toISOString();
const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export class GraphCalendar implements CalendarBackend {
  readonly id = 'graph';
  readonly invites = true;
  readonly keepsDeleted = true;
  /** Both are said of the mailbox itself, and no invitation can write them. */
  readonly vouches = { caller: true, answer: true };
  readonly #client: Pick<ApiWriter, 'json' | 'send'>;

  constructor(client: Pick<ApiWriter, 'json' | 'send'>) {
    this.#client = client;
  }

  async calendars(c: Credentials): Promise<Calendars> {
    const [me, { items, all }] = [await this.me(c), await this.#pages(c, `${ME}/calendars`, { $top: 100 })];
    const named = items.filter((x) => textIn(x, 'id') !== '');
    const calendars = named.map((x) => {
      const owner = textIn(objectIn(x, 'owner'), 'address');
      const writable = x['canEdit'] === true;
      return {
        ...{ id: textIn(x, 'id'), name: textIn(x, 'name'), timeZone: null, writable },
        isDefault: x['isDefaultCalendar'] === true,
        ...whoseIs({
          isOwners: owner === '' || me === '' ? null : isSame(owner, me),
          ...{ owner, isOnePersons: !writable },
        }),
      };
    });
    return { calendars, all: all && named.length === items.length };
  }
  async me(c: Credentials): Promise<string> {
    const me = await this.#client.json(c, ME, { $select: 'mail,userPrincipalName' });
    return textIn(me, 'mail') || textIn(me, 'userPrincipalName');
  }

  async list(
    ...[c, cal, r, zone, after]: [Credentials, CalendarInfo, TimeRange, string, string?]
  ): Promise<Listed> {
    const query = {
      ...{ startDateTime: iso(r.start), endDateTime: iso(r.end), $select: FIELDS, $top: PAGE },
      $orderby: 'start/dateTime',
    };
    // The address of the next page says all of the question itself.
    const pages = await (after === undefined
      ? this.#pages(c, calendarPath(cal, '/calendarView'), query)
      : this.#pages(c, after, {}));
    return readAll(pages, (x) => eventOf(x, zone), c.signal);
  }
  async get(c: Credentials, cal: CalendarInfo, id: string, zone: string): Promise<FoundEvent> {
    return standing(await this.#raw(c, cal, id), zone);
  }
  #raw(c: Credentials, cal: CalendarInfo, id: string): Promise<JsonObject> {
    return this.#client.json(c, eventPath(cal, id), { $select: FIELDS });
  }

  async audience(c: Credentials, cal: CalendarInfo): Promise<Seen> {
    if (cal.owner !== undefined) return ofOwner(cal.owner);
    if (cal.ofNobodySaid === true) return NOBODY_SAYS;
    try {
      const me = await this.me(c);
      const { items, all } = await this.#pages(c, calendarPath(cal, '/calendarPermissions'), { $top: 100 });
      // A list without anybody in it, not even with no right at all, says nothing of who can look.
      if (!all || items.length === 0) return NOBODY_SAYS;
      const others = items.flatMap((x) => {
        const [who, role] = [objectIn(x, 'emailAddress'), textIn(x, 'role')];
        const name = textIn(who, 'address').toLowerCase() || textIn(who, 'name') || 'somebody';
        if (role === 'none' || isSame(name, me)) return [];
        return [role === 'freeBusyRead' ? `${name}${BUSY_ONLY}` : name];
      });
      return seenBy(others);
    } catch (e) {
      if (tellsNobody(e)) return NOBODY_SAYS;
      throw e;
    }
  }

  async ahead(c: Credentials, cal: CalendarInfo, seriesId: string, from: number, most: number) {
    const series = eventOf(await this.#raw(c, cal, seriesId), 'UTC');
    const last = series === null ? null : lastEnd(series);
    // One without an end, or whose end nobody can work out, is never counted as few.
    if (last === null) return most;
    let n = 0;
    for (let at = from; at <= last && n < most; at += AHEAD_MS) {
      const { items, all } = await this.#pages(
        c,
        eventPath(cal, seriesId, '/instances'),
        { startDateTime: iso(at), endDateTime: iso(at + AHEAD_MS), $select: 'id', $top: PAGE },
        most,
      );
      n += items.length;
      if (!all) return most;
    }
    return Math.min(most, n);
  }

  async create(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string) {
    try {
      const { body } = await this.#client.send(c, 'POST', calendarPath(cal, '/events'), {
        body: { ...bodyOf(d, d, [], daysOf(d, zone)), transactionId: key },
      });
      const event = said(body, zone);
      if (event !== null) return { event, isOurs: event.version !== '' };
    } catch (e) {
      // It knows this number, so an earlier try of the same action has made it.
      throw e instanceof ProviderRefused && e.status === 409 ? new KnownNumber() : e;
    }
    const event = await lookAfter('event', async () => {
      const made = await this.#withKey(c, cal, key, around(d, zone));
      return made === null ? null : eventOf(made.x, zone);
    });
    if (event === null) throw new NotShown('event');
    return { event, isOurs: false };
  }
  async made(...[c, cal, d, key, zone, since]: Parameters<CalendarBackend['made']>): Promise<FoundEvent> {
    const near = await this.#withKey(c, cal, key, around(d, zone));
    if (near !== null) return standing(near.x, zone);
    // It may have been moved since. Only a list of all that was made from then on shows that this was not.
    if (since === undefined) throw new Unreadable('nobody can say whether this event is there');
    let made: { items: JsonObject[]; all: boolean };
    try {
      made = await this.#pages(c, calendarPath(cal, '/events'), {
        ...{ $filter: `createdDateTime ge ${iso(since)}`, $select: FIELDS, $top: PAGE },
      });
    } catch (e) {
      throw e instanceof ProviderRefused
        ? new Unreadable('this calendar does not say what was made in it')
        : e;
    }
    const there = made.items.find((x) => textIn(x, 'transactionId') === key);
    if (there !== undefined) return standing(there, zone);
    throw made.all ? notThere() : new Unreadable('this calendar was not read whole');
  }
  /** The event that was made with this number, where it was to be. */
  async #withKey(
    c: Credentials,
    cal: CalendarInfo,
    key: string,
    r: TimeRange,
  ): Promise<{ x: JsonObject } | null> {
    const { items } = await this.#pages(c, calendarPath(cal, '/calendarView'), {
      ...{ startDateTime: iso(r.start), endDateTime: iso(r.end), $select: FIELDS, $top: PAGE },
    });
    const x = items.find((one) => textIn(one, 'transactionId') === key);
    return x === undefined ? null : { x };
  }

  async update(c: Credentials, cal: CalendarInfo, at: At, d: EventChanges, zone: string) {
    const now = await this.#asLooked(c, cal, at);
    const before = eventOf(now, zone);
    if (before === null) throw new XinuError('conflict', 'the event cannot be read as it is now');
    this.check(d, before, d.start ?? before.start);
    // A whole day stays one of the zone in which it is kept, wherever the owner is when it is changed or put back.
    const days = daysOf(d.days === undefined ? before : d, zone);
    const { body } = await this.#client.send(c, 'PATCH', eventPath(cal, at.id), {
      ...{ body: bodyOf(d, { ...before, ...d }, listIn(now, 'attendees'), days), version: at.version },
    });
    const event = said(body, zone);
    if (event !== null) return { event, isOurs: event.version !== '' };
    return { event: await lookAfter('event', () => this.get(c, cal, at.id, zone)), isOurs: false };
  }
  async remove(c: Credentials, cal: CalendarInfo, at: At): Promise<Removed> {
    await this.#asLooked(c, cal, at);
    const { status } = await this.#client.send(c, 'DELETE', eventPath(cal, at.id), { version: at.version });
    return status === ACCEPTED ? { left: null, isSeen: false } : { left: '', isSeen: true };
  }
  /** Microsoft takes no condition with an answer. So it is read once more right before, and what stands there is told. */
  async respond(
    c: Credentials,
    cal: CalendarInfo,
    at: At,
    r: Response,
    comment: string | undefined,
    zone: string,
  ): Promise<Answered> {
    const now = await this.#asLooked(c, cal, at);
    const event = eventOf(now, zone);
    if (event === null || now['isOrganizer'] === true)
      throw new XinuError('conflict', 'the owner is not invited to this event');
    await this.#client.send(c, 'POST', eventPath(cal, at.id, `/${ACTS[r]}`), {
      body: { sendResponse: true, ...(comment === undefined ? {} : { comment }) },
    });
    // It says only that it has taken the answer, so this look is what shows it. One that was declined is often gone.
    const after = await this.get(c, cal, at.id, zone).catch((e: unknown) => {
      return e instanceof XinuError && e.code === 'not_found' ? ('gone' as const) : null;
    });
    if (after === null || after === 'gone') return { event, isSeen: after === 'gone' && r === 'declined' };
    const isSeen = after.myResponse === r;
    const isMoved = after.startUtc !== event.startUtc || after.endUtc !== event.endUtc;
    return isMoved ? { event, movedTo: after, isSeen } : { event, isSeen };
  }

  check(d: EventChanges, e: FoundEvent | null, start: EventTime): void {
    if (d.recurrence !== undefined && d.recurrence !== '') graphRule(parseRule(d.recurrence), start);
    // The address of the meeting stands in its text and would go with it.
    if (d.notes !== undefined && e?.isOnline === true)
      throw new XinuError('unsupported', 'the notes of an online meeting can only be changed in Outlook');
  }
  /** Microsoft has no way back for a program, so it is made anew. The same number is never taken twice there. */
  async restore(c: Credentials, cal: CalendarInfo, _id: string, d: EventDraft, key: string, zone: string) {
    // One that an earlier try of this has made is looked for by this number, which the service says when it is given again.
    const there = await this.#withKey(c, cal, key, around(d, zone));
    if (there !== null) return standing(there.x, zone);
    return (await this.create(c, cal, d, key, zone)).event;
  }

  async busyOf(c: Credentials, addresses: readonly string[], r: TimeRange) {
    const at = (ms: number): JsonObject => ({ dateTime: iso(ms).slice(0, 19), timeZone: 'UTC' });
    const { body } = await this.#client.send(c, 'POST', `${ME}/calendar/getSchedule`, {
      body: {
        schedules: [...addresses],
        startTime: at(r.start),
        endTime: at(r.end),
        availabilityViewInterval: 30,
      },
    });
    const { items: all } = pageIn(body ?? {}, 'value');
    return new Map(
      addresses.map((a) => {
        const one = all.find((x) => isSame(textIn(x, 'scheduleId'), a));
        const said = pageIn(one ?? {}, 'scheduleItems');
        if (!said.isWhole || (one?.['error'] ?? null) !== null) return [a, null] as const;
        const busy = said.items
          .filter((x) => !['free', 'workingElsewhere'].includes(textIn(x, 'status')))
          .map((x) => ({ start: instant(objectIn(x, 'start')), end: instant(objectIn(x, 'end')) }));
        return [a, busy.some((b) => Number.isNaN(b.end - b.start)) ? null : busy] as const;
      }),
    );
  }

  async #asLooked(c: Credentials, cal: CalendarInfo, at: At): Promise<JsonObject> {
    const now = await this.#raw(c, cal, at.id);
    if (now['isCancelled'] === true) throw notThere();
    sameVersion('event', textIn(now, '@odata.etag'), at.version);
    return now;
  }
  async #pages(
    c: Credentials,
    path: string,
    query: Record<string, string | number>,
    most = Infinity,
  ): Promise<Pages> {
    const items: JsonObject[] = [];
    let isClean = true;
    let page = await this.#client.json(c, path, query);
    let asked = path;
    for (let n = 1; ; n += 1) {
      const got = pageIn(page, 'value', { next: '@odata.nextLink' });
      const { next } = got;
      items.push(...got.items);
      isClean &&= got.isWhole;
      if (next === '' || items.length >= most) return { items, all: isClean, next: '', isClean };
      // One that leads to itself leads nowhere.
      if (next === asked) return { items, all: false, next: '', isClean: false };
      if (n >= MOST_PAGES) return { items, all: false, next, isClean };
      page = await this.#client.json(c, (asked = next));
    }
  }
}
/** An event that is there. One that was called off stays in the calendar until the owner takes it out. */
function standing(x: JsonObject, zone: string): FoundEvent {
  const event = readable(() => eventOf(x, zone));
  if (event.status === 'cancelled') throw new CalledOff(event);
  return event;
}
/** What came back with a change that was made. Null: it is not to be read, which says nothing against the change. */
function said(body: JsonObject | null, zone: string): FoundEvent | null {
  try {
    return eventOf(body ?? {}, zone);
  } catch {
    return null;
  }
}
/** When the last one of a series is over at the latest, or null when it has no end or nobody can say. */
function lastEnd(e: FoundEvent): number | null {
  if (e.recurrence === undefined) return null;
  try {
    return countOf(parseRule(e.recurrence), e.start, e.end, MOST_COUNTED)?.end ?? null;
  } catch {
    return null;
  }
}

/** Where a new event is to be looked for. */
function around(d: EventDraft, zone: string): TimeRange {
  const start = utcOf(d.start, daysOf(d, zone));
  return { start: start - DAY_MS, end: start + 2 * DAY_MS };
}

// -- What Microsoft says

/** `2027-03-04T09:15:00.0000000` in UTC, for that is what every question here asks for. */
const instant = (o: JsonObject | undefined): number => Date.parse(`${textIn(o, 'dateTime').slice(0, 19)}Z`);

function eventOf(x: JsonObject, owners: string): FoundEvent | null {
  const id = textIn(x, 'id');
  const [startUtc, endUtc] = [instant(objectIn(x, 'start')), instant(objectIn(x, 'end'))];
  if (id === '' || Number.isNaN(endUtc - startUtc)) return null;
  const named = textIn(x, 'originalStartTimeZone');
  // A whole day begins at midnight where the event is kept, and with the owner where nobody says where that is.
  const kept = named === '' ? null : zoneNamed(named);
  const zone = kept ?? owners;
  const endZone = zoneNamed(textIn(x, 'originalEndTimeZone') || zone) ?? zone;
  const isAllDay = x['isAllDay'] === true;
  // A whole day stands there as midnight. Where it came out as another time, its own zone says which day it is.
  const day = (at: number): string => (at % DAY_MS === 0 ? iso(at).slice(0, 10) : dayIn(at, zone));
  const start: EventTime = isAllDay ? { kind: 'all_day', date: day(startUtc) } : timedAt(startUtc, zone);
  const end: EventTime = isAllDay
    ? { kind: 'all_day', date: day(endUtc) > day(startUtc) ? day(endUtc) : dayAfter(day(startUtc)) }
    : timedAt(endUtc, endZone);
  const said = objectIn(x, 'recurrence');
  const rule = said === undefined ? null : ruleOfGraph(said);
  const invited = recordsIn(x, 'attendees');
  const guests = (invited ?? []).filter((a) => a['type'] !== 'resource');
  const isMine = x['isOrganizer'] === true;
  const attendees = guests.flatMap((a) => {
    const who = objectIn(a, 'emailAddress');
    const address = textIn(who, 'address');
    if (address === '') return [];
    const response = ANSWERS[textIn(objectIn(a, 'status'), 'response')] ?? 'none';
    return [{ address, response, ...optional('name', textIn(who, 'name')) }];
  });
  const mine = textIn(objectIn(x, 'responseStatus'), 'response');
  const notes = textIn(objectIn(x, 'body'), 'content').trim();
  // Its texts have a form there that nobody here sees, and a place has an address and a point on the map.
  const richer = [
    // Of a zone that nobody here knows, nobody could write down the times again.
    ...(named !== '' && kept === null ? (['start', 'end'] as const) : finer(startUtc, endUtc)),
    ...(isPlainPlace(objectIn(x, 'location')) ? [] : (['location'] as const)),
    ...(notes === '' ? [] : (['notes'] as const)),
  ];
  const reminder = x['isReminderOn'] === true ? Number(x['reminderMinutesBeforeStart'] ?? 0) : null;
  return {
    ...{ id, seriesId: textIn(x, 'seriesMasterId') || (x['type'] === 'seriesMaster' ? id : null) },
    ...{ version: textIn(x, '@odata.etag'), title: textIn(x, 'subject'), start, end },
    ...(start.kind === 'all_day' && end.kind === 'all_day'
      ? {
          ...{ startUtc: midnightOf(start.date, zone), endUtc: midnightOf(end.date, zone) },
          ...(kept === null ? {} : { days: kept }),
        }
      : { startUtc, endUtc }),
    ...optional('location', textIn(objectIn(x, 'location'), 'displayName')),
    ...optional('notes', notes),
    ...optional('organiser', textIn(objectIn(objectIn(x, 'organizer'), 'emailAddress'), 'address')),
    ...{ isMine, attendees, reminder },
    attendeesKnown:
      (isMine || x['hideAttendees'] !== true) && invited !== null && attendees.length === guests.length,
    rooms: listIn(x, 'attendees')
      .filter((a) => a['type'] === 'resource')
      .map((a) => objectIn(a, 'emailAddress'))
      .map((who) => textIn(who, 'name') || textIn(who, 'address')),
    ...(isMine || mine === '' || mine === 'none' ? {} : { myResponse: ANSWERS[mine] ?? 'none' }),
    ...optional('number', textIn(x, 'transactionId')),
    ...optional('recurrence', rule === null ? '' : ruleText(rule)),
    status: x['isCancelled'] === true ? 'cancelled' : x['showAs'] === 'tentative' ? 'tentative' : 'confirmed',
    isFree: ['free', 'workingElsewhere'].includes(textIn(x, 'showAs')),
    ...(x['isOnlineMeeting'] === true ? { isOnline: true as const } : {}),
    ...(x['hasAttachments'] === true ? { holdsFiles: true as const } : {}),
    ...(richer.length === 0 ? {} : { richer }),
    ...(richer.length === 0 && isPlain(x) ? { comesBack: true as const } : {}),
  };
}
/** Whether it can be made anew from what is said of it here, and nothing would be missing. */
const isPlain = (x: JsonObject): boolean =>
  textIn(x, 'seriesMasterId') === '' &&
  ['', 'singleInstance'].includes(textIn(x, 'type')) &&
  x['isOnlineMeeting'] !== true &&
  x['hasAttachments'] !== true &&
  ['', 'busy'].includes(textIn(x, 'showAs')) &&
  ['', 'normal'].includes(textIn(x, 'sensitivity')) &&
  ['', 'normal'].includes(textIn(x, 'importance')) &&
  (!Array.isArray(x['categories']) || x['categories'].length === 0);
function isPlainPlace(x: JsonObject | undefined): boolean {
  const isEmpty = (o: JsonObject | undefined): boolean =>
    o === undefined || Object.entries(o).every(([k, v]) => k === 'type' || v === null || v === '');
  return (
    isEmpty(objectIn(x, 'address')) &&
    isEmpty(objectIn(x, 'coordinates')) &&
    ['locationUri', 'locationEmailAddress'].every((k) => textIn(x, k) === '')
  );
}

// -- What Microsoft is told

const timeOf = (t: EventTime, days: string): JsonObject =>
  t.kind === 'timed'
    ? t.second === true
      ? // Of a time that comes twice, the clock alone would mean the first.
        { dateTime: iso(utcOf(t, days)).slice(0, 19), timeZone: 'UTC' }
      : { dateTime: `${t.at}:00`, timeZone: t.timeZone }
    : { dateTime: `${t.date}T00:00:00`, timeZone: days };

/** `whole`: the event as it will be, for its two times and its rule are said together. */
function bodyOf(
  d: EventChanges,
  whole: Pick<EventDraft, 'start' | 'end'>,
  there: readonly JsonObject[],
  days: string,
): JsonObject {
  const isMoved = d.start !== undefined || d.end !== undefined;
  const address = (a: JsonObject): string => textIn(objectIn(a, 'emailAddress'), 'address');
  const rooms = there.filter((a) => a['type'] === 'resource');
  return {
    ...(d.title === undefined ? {} : { subject: d.title }),
    ...(isMoved
      ? {
          ...{ start: timeOf(whole.start, days), end: timeOf(whole.end, days) },
          isAllDay: whole.start.kind === 'all_day',
        }
      : {}),
    ...(d.reminder === undefined
      ? {}
      : {
          isReminderOn: d.reminder !== null,
          ...(d.reminder === null ? {} : { reminderMinutesBeforeStart: d.reminder }),
        }),
    ...(d.location === undefined ? {} : { location: { displayName: d.location } }),
    ...(d.notes === undefined ? {} : { body: { contentType: 'text', content: d.notes } }),
    ...(d.attendees === undefined
      ? {}
      : {
          attendees: [
            ...d.attendees.map(
              (one) =>
                there.find((a) => isSame(address(a), one)) ?? {
                  ...{ emailAddress: { address: one }, type: 'required' },
                },
            ),
            ...rooms,
          ],
        }),
    ...(d.recurrence === undefined
      ? {}
      : { recurrence: d.recurrence === '' ? null : graphRule(parseRule(d.recurrence), whole.start) }),
  };
}
