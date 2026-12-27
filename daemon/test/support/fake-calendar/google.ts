import type { JsonObject } from '@xinu/proto';
import type { Answer } from '../fixture-web.ts';
import { json } from '../fake-mail/box.ts';
import type { Book, Cal, Entry, Guest, Repeats, Shown, When } from './book.ts';

// The Calendar API of Google, version 3, as its public reference describes it, for the questions that are asked here.

export interface Question {
  method: string;
  path: string;
  query: URLSearchParams;
  body: JsonObject;
  ifMatch: string | undefined;
  scopes: readonly string[];
}
export const no = (status: number, reason: string): Answer =>
  json({ error: { code: status, message: 'words for a person', errors: [{ reason }] } }, status);
const S = 'https://www.googleapis.com/auth/calendar';
const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const ANSWERS = {
  ...{ none: 'needsAction', accepted: 'accepted', declined: 'declined', tentative: 'tentative' },
} as const;

/** `event1_20270304T091500Z`, or `event1_20270304` of whole days. */
const idOf = (e: Entry, at: number): string => {
  const text = new Date(at).toISOString().replaceAll(/[-:]|\.\d+/g, '');
  return `${e.id}_${e.start.date === undefined ? text : dayText(at)}`;
};
const dayText = (at: number): string =>
  new Date(at + 12 * 60 * 60_000).toISOString().slice(0, 10).replaceAll('-', '');
const etag = (e: Entry): string => `"${e.version}00${e.id.length}"`;

export function answerGoogle(book: Book, q: Question): Answer {
  const { path, method, query } = q;
  const has = (...any: string[]): boolean => any.some((s) => q.scopes.includes(`${S}${s}`));
  const mayRead = has('', '.readonly');
  if (!mayRead) return no(403, 'insufficientPermissions');
  if (path === '/users/me/calendarList/primary') {
    const usual = book.calendars.find((c) => c.usual);
    return usual === undefined ? no(404, 'notFound') : json(listed(book, usual));
  }
  if (path === '/users/me/calendarList') return paged(book, query, book.calendars, (c) => listed(book, c));
  if (path === '/freeBusy' && method === 'POST') return freeBusy(book, q.body);
  const [, id = '', rest = ''] = /^\/calendars\/([^/]+)(\/.*)$/.exec(path) ?? [];
  const cal = book.calendars.find((c) => c.id === decodeURIComponent(id));
  if (cal === undefined) return no(404, 'notFound');
  if (rest === '/acl') {
    if (!has('', '.acls', '.acls.readonly')) return no(403, 'insufficientPermissions');
    if (cal.role !== 'owner') return no(403, 'forbidden');
    const rule = (value: string, role: string): JsonObject => ({
      ...{ id: `user:${value}`, role },
      scope: value === 'default' ? { type: 'default' } : { type: 'user', value },
    });
    const all = [{ address: book.person.email, role: 'owner' }, ...cal.seenBy];
    return paged(book, query, all, (x) => rule(x.address, x.role));
  }
  if (method !== 'GET') {
    if (!has('', '.events')) return no(403, 'insufficientPermissions');
    if (cal.role === 'reader') return no(403, 'requiredAccessLevel');
  }
  if (rest === '/events') return method === 'POST' ? make(book, cal, q) : list(book, cal, query);
  const [, eventId = '', more = ''] = /^\/events\/([^/]+)(\/instances)?$/.exec(rest) ?? [];
  const e = book.find(decodeURIComponent(eventId), idOf);
  // Of one that was put into another calendar Google says here that it is cancelled.
  if (e !== null && method === 'GET' && more === '' && book.hasLeft(e.id, cal.id) && e.calendar !== cal.id)
    return json({ kind: 'calendar#event', id: e.id, etag: etag(e), status: 'cancelled' });
  if (e === null || e.calendar !== cal.id) return no(404, 'notFound');
  if (more !== '') {
    const from = Date.parse(query.get('timeMin') ?? '');
    const ahead = book.instances(e, idOf).filter((x) => !x.gone && x.endsAt > from);
    return paged(book, query, ahead, (x) => eventOf(book, cal, x));
  }
  if (method === 'GET') return json(eventOf(book, cal, e));
  if (q.ifMatch !== undefined && q.ifMatch !== etag(e)) return no(412, 'conditionNotMet');
  const tells = query.get('sendUpdates') === 'all';
  if (method === 'DELETE') {
    if (e.gone) return no(410, 'deleted');
    book.change(e, { gone: true });
    if (tells) book.tell('called off', e.title, isBy(book, e) ? e.guests.map((g) => g.address) : [e.by]);
    return { status: 204, body: '' };
  }
  return method === 'PATCH' ? patch(book, cal, e, q.body, tells) : no(405, 'httpMethodNotAllowed');
}

/** Google says of every calendar but somebody's usual one whose it is. The right to manage it comes from whoever gave it. */
const listed = (book: Book, c: Cal): JsonObject => ({
  ...{ id: c.id, summary: c.name, timeZone: c.zone, accessRole: c.role },
  ...(c.usual ? { primary: true } : {}),
  ...(c.usual || c.hidesOwner === true || !c.id.endsWith('calendar.google.com')
    ? {}
    : { dataOwner: c.owner ?? book.person.email }),
});
/** `as`: how one of them is said. Only those of this page are, for a calendar can have ten thousand. */
function paged<T>(book: Book, query: URLSearchParams, all: readonly T[], as: (x: T) => JsonObject): Answer {
  const at = Number(query.get('pageToken') ?? 0);
  const size = Math.min(book.page, Number(query.get('maxResults') ?? 250));
  const next = at + size;
  const said: JsonObject = {
    items: all.slice(at, next).map(as),
    ...(next < all.length ? { nextPageToken: String(next) } : { nextSyncToken: 'later' }),
  };
  // Whoever names fields gets these alone, and not even the token of the next page beside them.
  const named = query
    .get('fields')
    ?.replaceAll(/\([^)]*\)/g, '')
    .split(',');
  return json(
    Object.fromEntries(Object.entries(said).filter(([k]) => named === undefined || named.includes(k))),
  );
}
function list(book: Book, cal: Cal, query: URLSearchParams): Answer {
  // Without this, a series comes as one event, and its order cannot be asked for.
  if (query.get('singleEvents') !== 'true') return no(400, 'badRequest');
  const [from, to] = [Date.parse(query.get('timeMin') ?? ''), Date.parse(query.get('timeMax') ?? '')];
  if (Number.isNaN(to - from) || to <= from) return no(400, 'timeRangeEmpty');
  return paged(book, query, book.between(cal.id, from, to, idOf), (e) => eventOf(book, cal, e));
}
function freeBusy(book: Book, body: JsonObject): Answer {
  const [from, to] = [Date.parse(body['timeMin'] as string), Date.parse(body['timeMax'] as string)];
  // Google tells of three months at the most.
  if (!(to - from <= 93 * 24 * 60 * 60_000)) return no(400, 'timeRangeTooLong');
  const iso = (at: number): string => new Date(at).toISOString();
  const of = (id: string): JsonObject => {
    const busy = book.others.get(id);
    return busy === undefined
      ? { errors: [{ domain: 'global', reason: 'notFound' }], busy: [] }
      : { busy: busy.map((b) => ({ start: iso(b.start), end: iso(b.end) })) };
  };
  const items = body['items'] as { id: string }[];
  return json({ calendars: Object.fromEntries(items.map(({ id }) => [id, of(id)])) });
}

const isBy = (book: Book, e: Entry): boolean => e.by.toLowerCase() === book.person.email.toLowerCase();
function eventOf(book: Book, cal: Cal, e: Shown): JsonObject {
  const time = (w: When, at: number): JsonObject => {
    if (w.date !== undefined) return { date: w.date };
    const zone = w.zone ?? cal.zone;
    const local = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
    return { dateTime: local.toString({ timeZoneName: 'never', smallestUnit: 'second' }), timeZone: zone };
  };
  const hidden = e.hidesGuests && !isBy(book, e);
  const guests = hidden ? e.guests.filter((g) => g.address === book.person.email) : e.guests;
  return {
    ...{ kind: 'calendar#event', etag: etag(e), id: e.id, status: e.gone ? 'cancelled' : 'confirmed' },
    ...(e.title === '' ? {} : { summary: e.title }),
    ...(e.place === '' ? {} : { location: e.place }),
    ...(e.notes === '' ? {} : { description: e.notes }),
    ...(e.by === '' ? {} : { organizer: { email: e.by, ...(isBy(book, e) ? { self: true } : {}) } }),
    ...{ start: time(e.start, e.startsAt), end: time(e.end, e.endsAt), eventType: e.kind },
    ...(e.free ? { transparency: 'transparent' } : {}),
    ...(e.online ? { conferenceData: { conferenceId: 'abc' } } : {}),
    ...(e.files ? { attachments: [{ title: 'plan.pdf', fileUrl: 'https://drive.example/plan' }] } : {}),
    ...(hidden ? { guestsCanSeeOtherGuests: false } : {}),
    ...(e.of !== undefined && e.repeats === undefined ? { recurringEventId: e.of.series } : {}),
    ...(e.repeats === undefined ? {} : { recurrence: e.repeats.said as string[] }),
    ...(guests.length === 0
      ? {}
      : {
          attendees: guests.map((g) => ({
            ...{ email: g.address, responseStatus: ANSWERS[g.answer] },
            ...(g.name === undefined ? {} : { displayName: g.name }),
            ...(g.address === book.person.email ? { self: true } : {}),
            ...(g.room === true ? { resource: true } : {}),
          })),
        }),
    ...e.more,
  };
}

/** Null: Google would not take it. */
function whenIn(v: unknown): When | null {
  const o = (v ?? {}) as Record<string, string | null | undefined>;
  if (typeof o['date'] === 'string' && (o['dateTime'] ?? null) === null) return { date: o['date'] };
  const [at, zone] = [o['dateTime'], o['timeZone']];
  if (typeof at !== 'string' || (o['date'] ?? null) !== null) return null;
  if (typeof zone !== 'string') return null;
  const [, wall, offset] = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}([+-]\d{2}:\d{2})?$/.exec(at) ?? [];
  if (wall === undefined) return null;
  // With an offset it is that very moment, also in the hour that comes twice.
  return { at: wall, zone, ...(offset === undefined ? {} : { moment: Date.parse(at) }) };
}
export function repeatsIn(lines: unknown): Repeats | null {
  const rule = (lines as string[]).find((l) => l.startsWith('RRULE:'));
  const parts = new Map(
    (rule ?? '')
      .slice(6)
      .split(';')
      .map((p) => p.split('=') as [string, string]),
  );
  const every = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month' }[parts.get('FREQ') ?? ''];
  if (every === undefined) return null;
  const [count, until] = [parts.get('COUNT'), parts.get('UNTIL')];
  return {
    ...{ every: every as Repeats['every'], interval: Number(parts.get('INTERVAL') ?? 1), said: lines },
    days: (parts.get('BYDAY') ?? '')
      .split(',')
      .filter(Boolean)
      .map((d) => DAYS.indexOf(d) + 1),
    ...(count === undefined ? {} : { count: Number(count) }),
    ...(until === undefined ? {} : { until: until.replace(/^(\d{4})(\d{2})(\d{2}).*$/, '$1-$2-$3') }),
  };
}
const guestsIn = (v: unknown): Guest[] =>
  (v as { email: string; responseStatus?: string; displayName?: string; resource?: true }[]).map((g) => ({
    address: g.email,
    ...(g.displayName === undefined ? {} : { name: g.displayName }),
    ...(g.resource === true ? { room: true as const } : {}),
    answer: (Object.entries(ANSWERS).find(([, s]) => s === g.responseStatus)?.[0] ??
      'none') as Guest['answer'],
  }));
/** What a body changes, or null when Google would refuse it. */
function fieldsIn(body: JsonObject): Partial<Entry> | null {
  const d: Partial<Entry> = {};
  for (const k of ['start', 'end'] as const)
    if (k in body) {
      const w = whenIn(body[k]);
      if (w === null) return null;
      d[k] = w;
    }
  if ('summary' in body) d.title = (body['summary'] as string | null) ?? '';
  if ('location' in body) d.place = (body['location'] as string | null) ?? '';
  if ('description' in body) d.notes = (body['description'] as string | null) ?? '';
  if ('attendees' in body) d.guests = guestsIn(body['attendees']);
  if (Array.isArray(body['recurrence'])) {
    const repeats = repeatsIn(body['recurrence']);
    if (repeats === null) return null;
    d.repeats = repeats;
  }
  return d;
}
const isOrdered = (book: Book, e: Entry): boolean => {
  const { startsAt, endsAt } = book.shown(e);
  return (e.start.date === undefined) === (e.end.date === undefined) && endsAt > startsAt;
};

function make(book: Book, cal: Cal, q: Question): Answer {
  const id = q.body['id'];
  if (typeof id !== 'string' || !/^[a-v0-9]{5,1024}$/.test(id)) return no(400, 'invalid');
  if (book.entries.some((e) => e.id === id) || book.taken.has(id)) return no(409, 'duplicate');
  const d = fieldsIn(q.body);
  if (d?.start === undefined || d.end === undefined) return no(400, 'required');
  const e = book.put({ ...d, start: d.start, id, calendar: cal.id, title: d.title ?? '' });
  if (!isOrdered(book, e)) {
    book.entries.pop();
    return no(400, 'timeRangeEmpty');
  }
  if (q.query.get('sendUpdates') === 'all')
    book.tell(
      'invited',
      e.title,
      e.guests.map((g) => g.address),
    );
  return json(eventOf(book, cal, book.shown(e)));
}
function patch(book: Book, cal: Cal, e: Shown, body: JsonObject, tells: boolean): Answer {
  // One that was deleted comes back with this one word and with nothing else.
  if (e.gone && body['status'] !== 'confirmed') return no(403, 'forbidden');
  const d = fieldsIn(body);
  if (d === null) return no(400, 'invalid');
  // In a meeting that somebody else called, a guest changes nothing but their own answer.
  const isGuests = Object.keys(body).every((k) => k === 'attendees');
  if (!isBy(book, e) && !isGuests) return no(403, 'forbiddenForNonOrganizer');
  const next = { ...e, ...d };
  if (!isOrdered(book, next)) return no(400, 'timeRangeEmpty');
  const now = book.change(e, { ...d, ...(body['status'] === 'confirmed' ? { gone: false } : {}) });
  if (body['recurrence'] === null) delete book.entries.find((x) => x.id === e.id)?.repeats;
  if (tells)
    if (isBy(book, e))
      book.tell('changed', now.title, [...new Set([...e.guests, ...now.guests].map((g) => g.address))]);
    else book.tell('answered', now.title, [e.by]);
  return json(eventOf(book, cal, book.shown(now)));
}
