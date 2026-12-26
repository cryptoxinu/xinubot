import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import {
  type Provider,
  type Refusal,
  idIn,
  isObject,
  listIn,
  objectIn,
  textIn,
} from '../shared/api-reader.ts';
import { type ApiWriter, ChangedMeanwhile } from '../shared/api-writer.ts';
import { optional } from './google.ts';
import { graphRule, parseRule, ruleOfGraph, ruleText } from './recurrence.ts';
import {
  type EventTime,
  type TimeRange,
  dayAfter,
  dayIn,
  localIn,
  midnightOf,
  utcOf,
  zoneNamed,
} from './time.ts';
import type {
  At,
  Attendee,
  CalendarBackend,
  CalendarInfo,
  EventChanges,
  EventDraft,
  FoundEvent,
  Listed,
  Response,
  StoreAudience,
} from './types.ts';

// The calendars of Microsoft Graph 1.0 as Microsoft publishes them, for work accounts and personal ones alike.

const ME = '/v1.0/me';
const PAGE = 200;
const MOST_PAGES = 12;
const DAY_MS = 24 * 60 * 60_000;
/** How far ahead the instances of a series are counted. Microsoft wants an end. */
const AHEAD_MS = 5 * 366 * DAY_MS;
const FIELDS = [
  ...['id', 'seriesMasterId', 'type', 'subject', 'body', 'start', 'end', 'isAllDay', 'originalStartTimeZone'],
  ...['originalEndTimeZone', 'location', 'organizer', 'isOrganizer', 'attendees', 'responseStatus', 'showAs'],
  ...['isCancelled', 'recurrence', 'transactionId', 'isOnlineMeeting', 'hideAttendees'],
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
const eventPath = (id: string, rest = ''): string => `${ME}/events/${idIn(id, 'event')}${rest}`;
const iso = (at: number): string => new Date(at).toISOString();
const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export class GraphCalendar implements CalendarBackend {
  readonly id = 'graph';
  readonly invites = true;
  readonly keepsDeleted = true;
  readonly #client: Pick<ApiWriter, 'json' | 'send'>;

  constructor(client: Pick<ApiWriter, 'json' | 'send'>) {
    this.#client = client;
  }

  async calendars(c: Credentials): Promise<CalendarInfo[]> {
    const [me, { items }] = [await this.me(c), await this.#pages(c, `${ME}/calendars`, { $top: 100 })];
    return items
      .filter((x) => textIn(x, 'id') !== '')
      .map((x) => {
        const owner = textIn(objectIn(x, 'owner'), 'address');
        const [isOwn, writable] = [owner === '' || isSame(owner, me), x['canEdit'] === true];
        return {
          ...{ id: textIn(x, 'id'), name: textIn(x, 'name'), timeZone: null, writable },
          isDefault: x['isDefaultCalendar'] === true,
          ...(isOwn ? {} : { owner, ...(writable ? {} : { person: owner }) }),
        };
      });
  }
  async me(c: Credentials): Promise<string> {
    const me = await this.#client.json(c, ME, { $select: 'mail,userPrincipalName' });
    return textIn(me, 'mail') || textIn(me, 'userPrincipalName');
  }

  async list(c: Credentials, cal: CalendarInfo, r: TimeRange, zone: string): Promise<Listed> {
    const { items, all } = await this.#pages(c, calendarPath(cal, '/calendarView'), {
      ...{ startDateTime: iso(r.start), endDateTime: iso(r.end), $select: FIELDS, $top: PAGE },
      $orderby: 'start/dateTime',
    });
    const events = items.flatMap((x) => eventOf(x, zone) ?? []);
    return { events: events.filter((e) => e.status !== 'cancelled'), all };
  }
  async get(c: Credentials, _cal: CalendarInfo, id: string, zone: string): Promise<FoundEvent> {
    const event = eventOf(await this.#raw(c, id), zone);
    if (event === null || event.status === 'cancelled') throw notThere();
    return event;
  }
  #raw(c: Credentials, id: string): Promise<JsonObject> {
    return this.#client.json(c, eventPath(id), { $select: FIELDS });
  }

  async audience(c: Credentials, cal: CalendarInfo): Promise<StoreAudience> {
    if (cal.owner !== undefined) return 'others';
    try {
      const me = await this.me(c);
      const { items, all } = await this.#pages(c, calendarPath(cal, '/calendarPermissions'), { $top: 100 });
      if (!all) return 'unknown';
      const others = items.filter(
        (x) => textIn(x, 'role') !== 'none' && !isSame(textIn(objectIn(x, 'emailAddress'), 'address'), me),
      );
      return others.length > 0 ? 'others' : 'own';
    } catch (e) {
      if (e instanceof XinuError) return 'unknown';
      throw e;
    }
  }

  async ahead(c: Credentials, _cal: CalendarInfo, seriesId: string, from: number, most: number) {
    const all = await this.#client.json(c, eventPath(seriesId, '/instances'), {
      ...{ startDateTime: iso(from), endDateTime: iso(from + AHEAD_MS), $select: 'id', $top: most },
    });
    return Math.min(most, listIn(all, 'value').length);
  }

  async create(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string) {
    const { body } = await this.#client.send(c, 'POST', calendarPath(cal, '/events'), {
      body: { ...bodyOf(d, d, [], zone), transactionId: key },
    });
    const event = eventOf(body ?? {}, zone);
    if (event === null)
      throw new XinuError('provider_error', 'the calendar service did not say what it made');
    return event;
  }
  async made(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string) {
    const start = utcOf(d.start, zone);
    const range = { startDateTime: iso(start - DAY_MS), endDateTime: iso(start + 2 * DAY_MS) };
    const { items, all } = await this.#pages(c, calendarPath(cal, '/calendarView'), {
      ...{ ...range, $select: FIELDS, $top: PAGE },
    });
    const there = items.find((x) => textIn(x, 'transactionId') === key);
    if (there === undefined && !all) throw new XinuError('provider_error', 'the calendar was not read whole');
    return there === undefined ? null : eventOf(there, zone);
  }

  async update(c: Credentials, _cal: CalendarInfo, at: At, d: EventChanges, zone: string) {
    const now = await this.#asLooked(c, at);
    const before = eventOf(now, zone);
    if (before === null) throw notThere();
    this.check(d, before, d.start ?? before.start);
    const { body } = await this.#client.send(c, 'PATCH', eventPath(at.id), {
      ...{ body: bodyOf(d, { ...before, ...d }, listIn(now, 'attendees'), zone), version: at.version },
    });
    return eventOf(body ?? {}, zone) ?? eventOrThrow(eventOf(await this.#raw(c, at.id), zone));
  }
  async remove(c: Credentials, _cal: CalendarInfo, at: At): Promise<void> {
    await this.#asLooked(c, at);
    await this.#client.send(c, 'DELETE', eventPath(at.id), { version: at.version });
  }
  async respond(c: Credentials, _cal: CalendarInfo, id: string, r: Response, comment?: string) {
    const now = await this.#raw(c, id);
    if (now['isCancelled'] === true || now['isOrganizer'] === true)
      throw new XinuError('conflict', 'the owner is not invited to this event');
    await this.#client.send(c, 'POST', eventPath(id, `/${ACTS[r]}`), {
      body: { sendResponse: true, ...(comment === undefined ? {} : { comment }) },
    });
  }

  check(d: EventChanges, e: FoundEvent | null, start: EventTime): void {
    if (d.recurrence !== undefined && d.recurrence !== '') graphRule(parseRule(d.recurrence), start);
    // The address of the meeting stands in its text and would go with it.
    if (d.notes !== undefined && e?.isOnline === true)
      throw new XinuError('unsupported', 'the notes of an online meeting can only be changed in Outlook');
  }
  /** Microsoft has no way back for a program, so it is made anew: alone, and without the meeting that was joined there. */
  canRestore(e: Pick<FoundEvent, 'seriesId' | 'isOnline'>): boolean {
    return e.seriesId === null && e.isOnline !== true;
  }
  async restore(c: Credentials, cal: CalendarInfo, _id: string, d: EventDraft, key: string, zone: string) {
    return (await this.made(c, cal, d, key, zone)) ?? this.create(c, cal, d, key, zone);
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
    const all = listIn(body ?? {}, 'value');
    return new Map(
      addresses.map((a) => {
        const one = all.find((x) => isSame(textIn(x, 'scheduleId'), a));
        if (one === undefined || objectIn(one, 'error') !== undefined || !Array.isArray(one['scheduleItems']))
          return [a, null] as const;
        const busy = listIn(one, 'scheduleItems')
          .filter((x) => !['free', 'workingElsewhere'].includes(textIn(x, 'status')))
          .map((x) => ({ start: instant(objectIn(x, 'start')), end: instant(objectIn(x, 'end')) }));
        return [a, busy.some((b) => Number.isNaN(b.end - b.start)) ? null : busy] as const;
      }),
    );
  }

  async #asLooked(c: Credentials, at: At): Promise<JsonObject> {
    const now = await this.#raw(c, at.id);
    if (now['isCancelled'] === true) throw notThere();
    if (textIn(now, '@odata.etag') !== at.version) throw new ChangedMeanwhile('event');
    return now;
  }
  async #pages(
    c: Credentials,
    path: string,
    query: Record<string, string | number>,
  ): Promise<{ items: JsonObject[]; all: boolean }> {
    const items: JsonObject[] = [];
    let page = await this.#client.json(c, path, query);
    for (let n = 1; ; n += 1) {
      items.push(...listIn(page, 'value'));
      const next = textIn(page, '@odata.nextLink');
      if (next === '') return { items, all: true };
      if (n >= MOST_PAGES) return { items, all: false };
      page = await this.#client.json(c, next);
    }
  }
}
function eventOrThrow(e: FoundEvent | null): FoundEvent {
  if (e === null) throw notThere();
  return e;
}

// -- What Microsoft says

/** `2027-03-04T09:15:00.0000000` in UTC, for that is what every question here asks for. */
const instant = (o: JsonObject | undefined): number => Date.parse(`${textIn(o, 'dateTime').slice(0, 19)}Z`);

function eventOf(x: JsonObject, owners: string): FoundEvent | null {
  const id = textIn(x, 'id');
  const [startUtc, endUtc] = [instant(objectIn(x, 'start')), instant(objectIn(x, 'end'))];
  if (id === '' || Number.isNaN(endUtc - startUtc)) return null;
  const zone = zoneNamed(textIn(x, 'originalStartTimeZone') || owners) ?? owners;
  const endZone = zoneNamed(textIn(x, 'originalEndTimeZone') || zone) ?? zone;
  const isAllDay = x['isAllDay'] === true;
  // A whole day stands there as midnight. Where it came out as another time, its own zone says which day it is.
  const day = (at: number): string => (at % DAY_MS === 0 ? iso(at).slice(0, 10) : dayIn(at, zone));
  const start: EventTime = isAllDay
    ? { kind: 'all_day', date: day(startUtc) }
    : { kind: 'timed', at: localIn(startUtc, zone), timeZone: zone };
  const end: EventTime = isAllDay
    ? { kind: 'all_day', date: day(endUtc) > day(startUtc) ? day(endUtc) : dayAfter(day(startUtc)) }
    : { kind: 'timed', at: localIn(endUtc, endZone), timeZone: endZone };
  const said = objectIn(x, 'recurrence');
  const rule = said === undefined ? null : ruleOfGraph(said);
  const isMine = x['isOrganizer'] === true;
  const attendees = listIn(x, 'attendees').flatMap((a) => {
    const who = objectIn(a, 'emailAddress');
    const address = textIn(who, 'address');
    if (address === '' || a['type'] === 'resource') return [];
    const response = ANSWERS[textIn(objectIn(a, 'status'), 'response')] ?? 'none';
    return [{ address, response, ...optional('name', textIn(who, 'name')) }];
  });
  const mine = textIn(objectIn(x, 'responseStatus'), 'response');
  return {
    ...{ id, seriesId: textIn(x, 'seriesMasterId') || (x['type'] === 'seriesMaster' ? id : null) },
    ...{ version: textIn(x, '@odata.etag'), title: textIn(x, 'subject'), start, end },
    ...(start.kind === 'all_day' && end.kind === 'all_day'
      ? { startUtc: midnightOf(start.date, owners), endUtc: midnightOf(end.date, owners) }
      : { startUtc, endUtc }),
    ...optional('location', textIn(objectIn(x, 'location'), 'displayName')),
    ...optional('notes', textIn(objectIn(x, 'body'), 'content').trim()),
    ...optional('organiser', textIn(objectIn(objectIn(x, 'organizer'), 'emailAddress'), 'address')),
    ...{ isMine, attendees, attendeesKnown: isMine || x['hideAttendees'] !== true },
    ...(isMine || mine === '' || mine === 'none' ? {} : { myResponse: ANSWERS[mine] ?? 'none' }),
    ...optional('recurrence', rule === null ? '' : ruleText(rule)),
    status: x['isCancelled'] === true ? 'cancelled' : x['showAs'] === 'tentative' ? 'tentative' : 'confirmed',
    isFree: ['free', 'workingElsewhere'].includes(textIn(x, 'showAs')),
    ...(x['isOnlineMeeting'] === true ? { isOnline: true as const } : {}),
  };
}

// -- What Microsoft is told

const timeOf = (t: EventTime, days: string): JsonObject =>
  t.kind === 'timed'
    ? { dateTime: `${t.at}:00`, timeZone: t.timeZone }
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
