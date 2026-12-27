import type { JsonObject } from '@xinu/proto';
import type { Answer } from '../fixture-web.ts';
import { json } from '../fake-mail/box.ts';
import { no } from '../fake-mail/graph.ts';
import type { Book, Cal, Entry, Guest, Repeats, Shown, When } from './book.ts';
import type { Question } from './google.ts';

// Calendars in Microsoft Graph 1.0 as its public reference describes them, for the questions that are asked here.

const AT = 'https://graph.microsoft.com/v1.0/me';
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const ANSWERS = {
  ...{ none: 'notResponded', accepted: 'accepted', declined: 'declined', tentative: 'tentativelyAccepted' },
} as const;
const ACTS: Readonly<Record<string, Guest['answer']>> = {
  ...{ accept: 'accepted', decline: 'declined', tentativelyAccept: 'tentative' },
};
const idOf = (e: Entry, at: number): string => `${e.id}-on-${at.toString(36)}`;
/** Microsoft's ids have no `@` in them. */
const plainId = (c: Cal): string => c.id.replaceAll('@', '=');
const etag = (e: Entry): string => `W/"${e.id}-${e.version}"`;
const isBy = (book: Book, e: Entry): boolean => e.by.toLowerCase() === book.person.email.toLowerCase();

export function answerGraph(book: Book, q: Question, prefer: string): Answer {
  const { method, query } = q;
  const path = decodeURIComponent(q.path);
  const has = (s: RegExp): boolean => q.scopes.some((x) => s.test(x));
  if (path === '')
    return has(/user\.read$/i)
      ? json({ mail: book.person.email, userPrincipalName: `upn-${book.person.email}` })
      : no(403, 'ErrorAccessDenied');
  // Without these, times come in another zone, texts as HTML, and ids change with the folder.
  if (!/outlook\.timezone="UTC"/.test(prefer) || !/body-content-type="text"/.test(prefer))
    return no(400, 'ErrorInvalidRequest');
  if (path === '/calendar/getSchedule' && method === 'POST')
    return has(/calendars\.read(?:write)?$/i) ? schedule(book, q.body) : no(403, 'ErrorAccessDenied');
  if (!has(method === 'GET' ? /calendars\.read(?:write)?$/i : /calendars\.readwrite$/i))
    return no(403, 'ErrorAccessDenied');

  if (path === '/calendars') return paged(book, path, query, book.calendars, calendarOf(book));
  const inCalendar = /^\/calendars\/([^/]+)\/(calendarView|calendarPermissions|events)$/.exec(path);
  if (inCalendar !== null) {
    const cal = book.calendars.find((c) => plainId(c) === inCalendar[1]);
    if (cal === undefined) return no(404, 'ErrorItemNotFound');
    if (inCalendar[2] === 'calendarPermissions')
      return paged(book, path, query, [{ address: 'My Organization', role: 'none' }, ...cal.seenBy], (x) => ({
        id: x.address,
        role: x.role,
        emailAddress: { name: x.address, address: x.address },
      }));
    if (inCalendar[2] === 'events') {
      if (method === 'POST') return make(book, cal, q.body);
      const since = /^createdDateTime ge (\S+)$/.exec(query.get('$filter') ?? '')?.[1];
      if (since === undefined) return no(400, 'ErrorInvalidParameter');
      const all = book.entries.filter(
        (e) => e.calendar === cal.id && !e.gone && e.of === undefined && e.created >= Date.parse(since),
      );
      return paged(book, path, query, all, (e) => eventOf(book, book.shown(e)));
    }
    const [from, to] = [query.get('startDateTime') ?? '', query.get('endDateTime') ?? ''].map((s) =>
      Date.parse(s),
    );
    if (!((to ?? 0) > (from ?? 0))) return no(400, 'ErrorInvalidParameter');
    const all = book.between(cal.id, from ?? 0, to ?? 0, idOf);
    return paged(book, path, query, all, (e) => eventOf(book, e));
  }
  const [, below, id = '', act = ''] =
    /^(?:\/calendars\/([^/]+))?\/events\/([^/]+)(?:\/([A-Za-z]+))?$/.exec(path) ?? [];
  const e = book.find(id, idOf);
  if (e === null || e.gone) return no(404, 'ErrorItemNotFound');
  // Below the account an id leads to the event of any calendar; below a calendar only to one of its own.
  if (below !== undefined && below !== e.calendar.replaceAll('@', '=')) return no(404, 'ErrorItemNotFound');
  if (act === 'instances') {
    const from = Date.parse(query.get('startDateTime') ?? '');
    const to = Date.parse(query.get('endDateTime') ?? '');
    if (!(to > from)) return no(400, 'ErrorInvalidParameter');
    const ahead = book.instances(e, idOf).filter((x) => !x.gone && x.endsAt > from && x.startsAt < to);
    return paged(book, path, query, ahead, (x) => ({ id: x.id }));
  }
  const answer = ACTS[act];
  if (answer !== undefined && method === 'POST') {
    if (isBy(book, e)) return no(400, 'ErrorInvalidRequest');
    book.change(e, {
      guests: e.guests.map((g) => (g.address === book.person.email ? { ...g, answer } : g)),
    });
    if (q.body['sendResponse'] === true) book.tell('answered', e.title, [e.by]);
    return { status: 202, body: '' };
  }
  if (method === 'GET') return json(eventOf(book, e));
  if (q.ifMatch !== undefined && q.ifMatch !== etag(e)) return no(412, 'ErrorIrresolvableConflict');
  // Microsoft tells everybody who is invited, whatever the program wants.
  const guests = (x: Entry): string[] => x.guests.map((g) => g.address);
  if (method === 'DELETE') {
    book.change(e, { gone: true });
    if (isBy(book, e)) book.tell('called off', e.title, guests(e));
    return { status: 204, body: '' };
  }
  if (method !== 'PATCH') return no(405, 'ErrorInvalidRequest');
  const d = fieldsIn(q.body, e);
  if (d === null) return no(400, 'ErrorInvalidRequest');
  if (!isBy(book, e)) return no(403, 'ErrorAccessDenied');
  const now = book.change(e, d);
  if (q.body['recurrence'] === null) delete book.entries.find((x) => x.id === e.id)?.repeats;
  book.tell('changed', now.title, [...new Set([...guests(e), ...guests(now)])]);
  return json(eventOf(book, book.shown(now)));
}

const calendarOf =
  (book: Book) =>
  (c: Cal): JsonObject => ({
    ...{ id: plainId(c), name: c.name, isDefaultCalendar: c.usual, canEdit: c.role !== 'reader' },
    ...(c.hidesOwner === true ? {} : { owner: { name: 'x', address: c.owner ?? book.person.email } }),
  });
/** `as`: how one of them is said. Only those of this page are, for a calendar can have ten thousand. */
function paged<T>(
  ...[book, path, query, all, as]: [Book, string, URLSearchParams, readonly T[], (x: T) => JsonObject]
): Answer {
  const at = Number(query.get('$skip') ?? 0);
  const next = at + Math.min(book.page, Number(query.get('$top') ?? 10));
  const more = new URLSearchParams(query);
  more.set('$skip', String(next));
  return json({
    value: all.slice(at, next).map(as),
    ...(next < all.length ? { '@odata.nextLink': `${AT}${encodeURI(path)}?${more.toString()}` } : {}),
  });
}

const utc = (at: number): JsonObject => ({
  ...{ dateTime: `${new Date(at).toISOString().slice(0, 19)}.0000000`, timeZone: 'UTC' },
});
function eventOf(book: Book, e: Shown): JsonObject {
  const isMine = isBy(book, e);
  // A whole day is midnight of its own day, in whichever zone it is asked for.
  const time = (w: When, at: number): JsonObject =>
    utc(w.date === undefined ? at : Date.parse(`${w.date}T00:00:00Z`));
  // It keeps with a whole day the zone of whoever put it there.
  const zone = (w: When): string => {
    const own = w.zone ?? (w.date === undefined ? 'UTC' : book.zoneOf(e));
    return WINDOWS[own] ?? own;
  };
  const mine = e.guests.find((g) => g.address === book.person.email);
  const hides = e.hidesGuests && !isMine;
  return {
    ...{ '@odata.etag': etag(e), id: e.id, subject: e.title, isAllDay: e.start.date !== undefined },
    ...{ body: { contentType: 'text', content: e.notes }, location: { displayName: e.place } },
    ...{ start: time(e.start, e.startsAt), end: time(e.end, e.endsAt), isCancelled: e.gone },
    ...{ originalStartTimeZone: zone(e.start), originalEndTimeZone: zone(e.end) },
    ...{ organizer: { emailAddress: { name: e.by, address: e.by } }, isOrganizer: isMine },
    attendees: (hides ? [] : e.guests).map((g) => ({
      ...{
        type: g.room === true ? 'resource' : 'required',
        status: { response: ANSWERS[g.answer], time: '0001-01-01T00:00:00Z' },
      },
      emailAddress: { name: g.name ?? g.address, address: g.address },
    })),
    responseStatus: { response: isMine ? 'organizer' : ANSWERS[mine?.answer ?? 'none'] },
    ...{ showAs: e.free ? 'free' : 'busy', isOnlineMeeting: e.online, hideAttendees: e.hidesGuests },
    hasAttachments: e.files,
    ...{ seriesMasterId: e.of !== undefined && e.repeats === undefined ? e.of.series : null },
    ...{
      type: e.repeats !== undefined ? 'seriesMaster' : e.of === undefined ? 'singleInstance' : 'occurrence',
    },
    ...{ recurrence: (e.repeats?.said ?? null) as JsonObject | null, transactionId: e.key ?? null },
    ...{ isReminderOn: e.reminder !== null, reminderMinutesBeforeStart: e.reminder ?? 15 },
    ...{ sensitivity: 'normal', importance: 'normal', categories: [] },
    ...e.more,
  };
}
/** Microsoft says zones by names of its own. */
const WINDOWS: Readonly<Record<string, string>> = {
  ...{ 'Europe/Vienna': 'W. Europe Standard Time', 'America/New_York': 'Eastern Standard Time' },
};

function fieldsIn(body: JsonObject, there: Pick<Entry, 'start' | 'end'>): Partial<Entry> | null {
  const isDay = body['isAllDay'] ?? there.start.date !== undefined;
  const d: Partial<Entry> = {};
  for (const k of ['start', 'end'] as const) {
    const o = body[k] as { dateTime?: string; timeZone?: string } | undefined;
    if (o === undefined) continue;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(o.dateTime ?? '') || o.timeZone === undefined)
      return null;
    const at = (o.dateTime ?? '').slice(0, 16);
    if (isDay === true && !at.endsWith('T00:00')) return null;
    d[k] = isDay === true ? { date: at.slice(0, 10), zone: o.timeZone } : { at, zone: o.timeZone };
  }
  if (typeof body['subject'] === 'string') d.title = body['subject'];
  const place = body['location'] as { displayName: string } | undefined;
  if (place !== undefined) d.place = place.displayName;
  const text = body['body'] as { contentType: string; content: string } | undefined;
  if (text !== undefined) d.notes = text.content;
  if (body['isReminderOn'] === false) d.reminder = null;
  if (typeof body['reminderMinutesBeforeStart'] === 'number') d.reminder = body['reminderMinutesBeforeStart'];
  const guests = body['attendees'] as
    | { emailAddress: { address: string; name?: string }; status?: { response: string }; type?: string }[]
    | undefined;
  if (guests !== undefined)
    d.guests = guests.map((g) => ({
      address: g.emailAddress.address,
      ...(g.emailAddress.name === undefined ? {} : { name: g.emailAddress.name }),
      ...(g.type === 'resource' ? { room: true as const } : {}),
      answer: (Object.entries(ANSWERS).find(([, s]) => s === g.status?.response)?.[0] ??
        'none') as Guest['answer'],
    }));
  if (body['recurrence'] !== undefined && body['recurrence'] !== null) {
    const repeats = repeatsIn(body['recurrence'] as JsonObject);
    if (repeats === null) return null;
    d.repeats = repeats;
  }
  return d;
}
export function repeatsIn(said: JsonObject): Repeats | null {
  const { pattern, range } = said as unknown as {
    pattern: { type: string; interval: number; daysOfWeek?: string[] };
    range: { type: string; startDate?: string; numberOfOccurrences?: number; endDate?: string };
  };
  const every = { daily: 'day', weekly: 'week', absoluteMonthly: 'month' }[pattern.type];
  // Both of these are required, and a week needs its days.
  if (every === undefined || range.startDate === undefined) return null;
  if (every === 'week' && (pattern.daysOfWeek ?? []).length === 0) return null;
  return {
    ...{ every: every as Repeats['every'], interval: pattern.interval, said },
    days: (pattern.daysOfWeek ?? []).map((d) => DAYS.indexOf(d) + 1),
    ...(range.type === 'numbered' ? { count: range.numberOfOccurrences ?? 0 } : {}),
    ...(range.type === 'endDate' ? { until: range.endDate ?? '' } : {}),
  };
}

function make(book: Book, cal: Cal, body: JsonObject): Answer {
  if (cal.role === 'reader') return no(403, 'ErrorAccessDenied');
  const key = body['transactionId'];
  if (typeof key === 'string' && (book.taken.has(key) || book.entries.some((e) => e.key === key)))
    return no(409, 'ErrorDuplicateTransactionId');
  const d = fieldsIn(body, { start: {}, end: {} });
  if (d?.start === undefined || d.end === undefined) return no(400, 'ErrorInvalidRequest');
  const e = book.put({
    ...{ ...d, start: d.start, calendar: cal.id, title: d.title ?? '' },
    ...(typeof key === 'string' ? { key } : {}),
  });
  const { startsAt, endsAt } = book.shown(e);
  if (endsAt <= startsAt) {
    book.entries.pop();
    return no(400, 'ErrorPropertyValidationFailure');
  }
  book.tell(
    'invited',
    e.title,
    e.guests.map((g) => g.address),
  );
  return json(eventOf(book, book.shown(e)), 201);
}
function schedule(book: Book, body: JsonObject): Answer {
  const all = body['schedules'] as string[];
  // Twenty at the most, and for no longer than 62 days.
  const at = (k: string): number => Date.parse(`${(body[k] as { dateTime: string }).dateTime}Z`);
  if (all.length > 20 || at('endTime') - at('startTime') > 62 * 24 * 60 * 60_000)
    return no(400, 'ErrorInvalidParameter');
  return json({
    value: all.map((scheduleId) => {
      const busy = book.others.get(scheduleId);
      return busy === undefined
        ? { scheduleId, error: { responseCode: 'ErrorMailRecipientNotFound' } }
        : {
            scheduleId,
            scheduleItems: busy.map((b) => ({ status: 'busy', start: utc(b.start), end: utc(b.end) })),
          };
    }),
  });
}
