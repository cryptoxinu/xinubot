import { createHash } from 'node:crypto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type TimeRange, zoneNamed } from '../calendar/time.ts';
import type {
  Answered,
  At,
  CalendarBackend,
  CalendarInfo,
  EventChanges,
  EventDraft,
  FoundEvent,
  Listed,
  Seen,
} from '../calendar/types.ts';
import { ofOwner } from '../calendar/seen.ts';
import { ProviderRefused } from '../shared/api-reader.ts';
import { ChangedMeanwhile } from '../shared/api-writer.ts';
import { type DavClient, decoded, isOfKind, readersOf, samePlace, textOfProp } from './client.ts';
import {
  type Entry,
  type Me,
  type Named,
  NotSaid,
  endsBefore,
  entryIn,
  eventsIn,
  hasOthers,
  newFile,
  oneChanged,
  oneId,
  oneOf,
  onePutBack,
  oneTaken,
  repeats,
  wholeChanged,
  wholeOf,
  workedOut,
} from './events.ts';
import { componentsIn, lineOf } from './lines.ts';
import { type Said, childIn, childrenIn, hrefsIn, propfind, question, xmlText } from './xml.ts';

// Calendars over CalDAV (RFC 4791), as iCloud and most servers beside the two big suites have them.

const DAY_MS = 24 * 60 * 60_000;
const YEAR_MS = 366 * DAY_MS;
/** How far ahead the instances of a series are counted. */
const AHEAD_MS = 60 * YEAR_MS;
/** The longest look at once at a series that the server works out. */
const WORKED_OUT_MS = 2 * YEAR_MS;
/** What was read of a calendar is used again while its stamp stays the same, and never longer than this. */
const HELD_MS = 60 * 60_000;
const MOST_HELD = 40;
/** Entries that a server is asked to work out in one question. */
const AT_ONCE = 40;
const TYPE = 'text/calendar; charset=utf-8';
const CALENDARS = propfind([
  ...['d:resourcetype', 'd:displayname', 'd:owner', 'd:current-user-privilege-set', 'd:sync-token'],
  ...['d:share-access', 'c:supported-calendar-component-set', 'c:calendar-timezone', 's:getctag'],
  ...['s:invite', 's:publish-url', 'o:invite', 'o:owner-principal'],
]);

const notThere = (): XinuError => new XinuError('not_found', 'there is no such event in this account');
const noRoute = (what: string): never => {
  throw new XinuError(
    'unsupported',
    `other people are in this event, so the owner ${what} it in their calendar app, which tells them`,
    { reason: 'no_route' },
  );
};
const utc = (at: number): string => `${new Date(at).toISOString().slice(0, 19).replaceAll(/[-:]/g, '')}Z`;

/** An entry as the server has it, and how it is called here. */
interface Got {
  entry: Entry;
  named: Named;
  url: URL;
  etag: string;
}
interface Held {
  at: number;
  stamp: string;
  range: TimeRange;
  zone: string;
  listed: Listed;
}
/** An event is called by the name of its entry, and one of a series by its key behind that. */
const idOf = (name: string): string => Buffer.from(name, 'utf8').toString('base64url');
function partsIn(id: string): { name: string; key: string | null } {
  const [, own = '', key] = /^([\w-]{1,1500})(?:\.(-?\d{1,16}|\d{4}-\d{2}-\d{2}))?$/.exec(id) ?? [];
  const name = Buffer.from(own, 'base64url').toString('utf8');
  if (name === '' || idOf(name) !== own || /^\.+$|[/\p{Cc}]/u.test(name)) throw notThere();
  return { name, key: key ?? null };
}

export class DavCalendar implements CalendarBackend {
  readonly id = 'dav';
  readonly invites = false;
  readonly keepsDeleted = false;
  readonly #client: DavClient;
  readonly #clock: Pick<Clock, 'now'>;
  readonly #zone: () => string;
  readonly #held = new Map<string, Held>();

  /** `zone`: that of the owner, for the times in a calendar that name none. */
  constructor(client: DavClient, o: { clock: Pick<Clock, 'now'>; zone: () => string }) {
    [this.#client, this.#clock, this.#zone] = [client, o.clock, o.zone];
  }

  // -- The calendars

  async calendars(c: Credentials): Promise<CalendarInfo[]> {
    try {
      return await this.#calendars(c);
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      // The server has put them somewhere else since.
      this.#client.forget(c);
      return this.#calendars(c);
    }
  }
  async #calendars(c: Credentials): Promise<CalendarInfo[]> {
    const { principal } = await this.#client.home(c);
    const [all, usual] = [await this.#collections(c), await this.#usual(c)];
    return all.map(({ said: x, url }) => {
      const may = privilegesIn(x);
      const isOwn = isOfOwner(x, principal, url.href);
      const writable =
        may === null || may.has('all') || may.has('write') || (may.has('write-content') && may.has('bind'));
      const owner = isOwn ? undefined : (organiserIn(x) ?? 'somebody else');
      const stamp = textOfProp(x, 'getctag') || textOfProp(x, 'sync-token');
      return {
        ...{ id: url.pathname, name: textOfProp(x, 'displayname') || decoded(nameIn(url)) },
        ...{
          timeZone: zoneOf(x),
          writable,
          isDefault: usual !== null && samePlace(usual, url.href, url.href),
        },
        ...(owner === undefined ? {} : { owner, ...(writable ? {} : { person: owner }) }),
        ...(stamp === '' ? {} : { stamp }),
      };
    });
  }
  async #collections(c: Credentials): Promise<{ said: Said; url: URL }[]> {
    const { homes } = await this.#client.home(c);
    const found = new Map<string, { said: Said; url: URL }>();
    for (const home of homes) {
      const all = await this.#client.said(c, {
        ...{ method: 'PROPFIND', url: new URL(home), depth: 1, body: CALENDARS },
      });
      for (const said of all) {
        if (!isOfKind(said, 'calendar') || !takesEvents(said)) continue;
        const url = this.#client.at(c, said.href, home);
        found.set(url.pathname, { said, url });
      }
    }
    return [...found.values()];
  }
  /** The calendar into which the server itself puts what comes in. */
  async #usual(c: Credentials): Promise<string | null> {
    const { inbox } = await this.#client.home(c);
    if (inbox === null) return null;
    try {
      const [said] = await this.#client.said(c, {
        ...{ method: 'PROPFIND', url: new URL(inbox), depth: 0 },
        body: propfind(['c:schedule-default-calendar-URL']),
      });
      return hrefsIn(said?.props.get('schedule-default-calendar-URL'))[0] ?? null;
    } catch (e) {
      // Many have an inbox and let nobody look at it. The first calendar is the usual one then.
      if (e instanceof ProviderRefused || (e instanceof XinuError && e.code === 'not_found')) return null;
      throw e;
    }
  }
  async me(c: Credentials): Promise<string> {
    const { user } = this.#client.entered(c);
    const { addresses } = await this.#client.home(c);
    return addresses.includes(user.toLowerCase()) ? user : (addresses[0] ?? user);
  }
  async #allOfMe(c: Credentials): Promise<Me> {
    const { user } = this.#client.entered(c);
    return [...new Set([user.toLowerCase(), ...(await this.#client.home(c)).addresses])];
  }
  async audience(c: Credentials, cal: CalendarInfo): Promise<Seen> {
    const { principal } = await this.#client.home(c);
    const one = (await this.#collections(c)).find((x) => x.url.pathname === cal.id);
    if (one === undefined) throw notThere();
    return cal.owner === undefined ? readersOf(one.said, principal, one.url.href) : ofOwner(cal.owner);
  }

  // -- Reading

  async list(c: Credentials, cal: CalendarInfo, r: TimeRange, zone: string): Promise<Listed> {
    const { user, start } = this.#client.entered(c);
    const key = `${start.host} ${user} ${cal.id}`;
    const { stamp } = cal;
    const now = this.#clock.now();
    const held = this.#held.get(key);
    const isSame =
      held !== undefined &&
      [held.stamp === stamp, held.zone === zone, now - held.at < HELD_MS].every(Boolean) &&
      held.range.start <= r.start &&
      held.range.end >= r.end;
    // A day more than was asked for, so that the look that comes every few minutes finds the same again.
    const range = stamp === undefined ? r : { start: r.start, end: r.end + DAY_MS };
    const listed = isSame ? held.listed : await this.#read(c, cal, range, zone);
    if (stamp !== undefined && !isSame) {
      if (this.#held.size >= MOST_HELD) this.#held.clear();
      this.#held.set(key, { at: now, stamp, range, zone, listed });
    }
    const isIn = (e: FoundEvent): boolean =>
      e.startUtc < r.end && (e.endUtc > r.start || e.startUtc >= r.start);
    return { events: listed.events.filter(isIn), all: listed.all };
  }
  /** Lets go of what is held in memory. */
  letGo(): void {
    this.#held.clear();
  }
  async #read(c: Credentials, cal: CalendarInfo, r: TimeRange, zone: string): Promise<Listed> {
    const base = await this.#place(c, cal);
    const me = await this.#allOfMe(c);
    const filter = `<c:comp-filter name="VEVENT"><c:time-range start="${utc(r.start)}" end="${utc(r.end)}"/></c:comp-filter>`;
    let all: Said[];
    try {
      all = await this.#client.said(c, {
        ...{ method: 'REPORT', url: base, depth: 1 },
        body: question(
          'c:calendar-query',
          `<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR">${filter}</c:comp-filter></c:filter>`,
        ),
      });
    } catch (e) {
      // More than anybody here reads: it is not known, which is never the same as free.
      if (e instanceof XinuError && e.code === 'unsupported') return { events: [], all: false };
      throw e;
    }
    const listed: Listed = { events: [], all: true };
    const left: Got[] = [];
    for (const said of all) {
      const text = said.props.get('calendar-data')?.text ?? '';
      const url = this.#entryAt(c, said.href, base);
      if (url === null) continue;
      try {
        const got = gotOf(said, text, url, me, zone);
        if (got === null) continue;
        try {
          listed.events.push(...eventsIn(got.entry, got.named, r));
        } catch (e) {
          if (!(e instanceof NotSaid)) throw e;
          left.push(got);
        }
      } catch (e) {
        // One that is not to be read hides no other, and the calendar is not known whole.
        if (!(e instanceof XinuError || e instanceof NotSaid)) throw e;
        listed.all = false;
      }
    }
    for (let n = 0; n < left.length; n += AT_ONCE) {
      const { events, all: isAll } = await this.#workedOut(c, base, left.slice(n, n + AT_ONCE), r, zone);
      listed.events.push(...events);
      if (!isAll) listed.all = false;
    }
    return listed;
  }
  /** A way of repeating that nobody here can work out is left to the server (rule 33). */
  async #workedOut(
    c: Credentials,
    base: URL,
    all: readonly Got[],
    r: TimeRange,
    zone: string,
  ): Promise<Listed> {
    const range = { start: r.start, end: Math.min(r.end, r.start + WORKED_OUT_MS) };
    const data = `<c:calendar-data><c:expand start="${utc(range.start)}" end="${utc(range.end)}"/></c:calendar-data>`;
    const said = await this.#multiget(c, base, all, data);
    const listed: Listed = { events: [], all: range.end === r.end };
    for (const x of said) {
      const url = this.#entryAt(c, x.href, base);
      const got = all.find((g) => g.url.pathname === url?.pathname);
      const text = x.props.get('calendar-data')?.text ?? '';
      if (got === undefined || text === '') continue;
      try {
        listed.events.push(...workedOut(text, got.named, zone, repeats(got.entry)));
      } catch (e) {
        if (!(e instanceof XinuError || e instanceof NotSaid)) throw e;
        listed.all = false;
      }
    }
    return listed;
  }
  #multiget(c: Credentials, base: URL, all: readonly { url: URL }[], data: string): Promise<Said[]> {
    const hrefs = all.map((g) => `<d:href>${xmlText(g.url.pathname)}</d:href>`).join('');
    return this.#client.said(c, {
      ...{ method: 'REPORT', url: base, depth: 1 },
      body: question('c:calendar-multiget', `<d:prop><d:getetag/>${data}</d:prop>${hrefs}`),
    });
  }

  async get(c: Credentials, cal: CalendarInfo, id: string, zone: string): Promise<FoundEvent> {
    const { name, key } = partsIn(id);
    const got = await this.#entry(c, cal, name, zone);
    const event = key === null ? wholeOf(got.entry, got.named) : await this.#one(c, cal, got, key, zone);
    if (event === null || event.status === 'cancelled') throw notThere();
    return event;
  }
  async #one(
    c: Credentials,
    cal: CalendarInfo,
    got: Got,
    key: string,
    zone: string,
  ): Promise<FoundEvent | null> {
    try {
      return oneOf(got.entry, got.named, key);
    } catch (e) {
      if (!(e instanceof NotSaid)) throw e;
    }
    const at = /^\d{4}-/.test(key) ? Date.parse(`${key}T00:00:00Z`) : Number(key);
    const range = { start: at - DAY_MS, end: at + DAY_MS };
    const { events } = await this.#workedOut(c, await this.#place(c, cal), [got], range, zone);
    return events.find((e) => e.id === oneId(got.named.id, key)) ?? null;
  }
  async #entry(c: Credentials, cal: CalendarInfo, name: string, zone: string): Promise<Got> {
    const base = await this.#place(c, cal);
    const url = new URL(encodeURIComponent(name), base);
    const [said] = await this.#multiget(c, base, [{ url }], '<c:calendar-data/>');
    const text = said?.props.get('calendar-data')?.text ?? '';
    if (said === undefined || said.status === 404 || text === '') throw notThere();
    let got: Got | null;
    try {
      got = gotOf(said, text, url, await this.#allOfMe(c), zone);
    } catch (e) {
      if (!(e instanceof NotSaid)) throw e;
      throw new XinuError(
        'unsupported',
        'this series was changed from one day on, which only its own app can show',
      );
    }
    if (got === null) throw notThere();
    return got;
  }
  /** The address of a calendar, at the server that has it today. */
  async #place(c: Credentials, cal: CalendarInfo): Promise<URL> {
    const { homes } = await this.#client.home(c);
    const home = homes.find((h) => cal.id.startsWith(new URL(h).pathname)) ?? homes[0] ?? '';
    const url = this.#client.at(c, cal.id, home);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url;
  }
  /** An entry that lies directly in this calendar. Null for the calendar itself and for whatever else is named. */
  #entryAt(c: Credentials, href: string, base: URL): URL | null {
    const url = this.#client.at(c, href, base.href);
    const name = nameIn(url);
    const isIn = samePlace(new URL('.', url).href, base.href, base.href) && !url.pathname.endsWith('/');
    return isIn && name !== '' ? url : null;
  }

  async ahead(c: Credentials, cal: CalendarInfo, seriesId: string, from: number, most: number) {
    const got = await this.#entry(c, cal, partsIn(seriesId).name, this.#zone());
    try {
      const n = eventsIn(got.entry, got.named, { start: from, end: from + AHEAD_MS }).length;
      // What may go on after so long a look is not counted, and so counts as many.
      return n >= most || !endsBefore(got.entry, from + AHEAD_MS) ? most : n;
    } catch (e) {
      if (e instanceof NotSaid) return most;
      throw e;
    }
  }

  // -- Changing (rule 34)

  check(d: EventChanges, e: FoundEvent | null): void {
    if ((d.attendees ?? []).length > 0) noRoute('changes');
    if (e !== null && e.attendees.some((a) => a.isMe !== true)) noRoute('changes');
  }
  async create(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string) {
    this.check(d, null);
    const name = nameFor(key);
    const url = new URL(name, await this.#place(c, cal));
    const body = newFile(d, name.replace(/\.ics$/, ''), this.#clock.now());
    try {
      await this.#client.change(c, 'PUT', url, { body, type: TYPE, none: true });
    } catch (e) {
      // It is there already, made by an earlier try with the same key.
      if (!(e instanceof ChangedMeanwhile)) throw e;
    }
    return this.get(c, cal, idOf(name), zone);
  }
  async made(c: Credentials, cal: CalendarInfo, _d: EventDraft, key: string, zone: string) {
    try {
      return await this.get(c, cal, idOf(nameFor(key)), zone);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  }
  async update(c: Credentials, cal: CalendarInfo, at: At, d: EventChanges, zone: string) {
    const { got, key } = await this.#asLooked(c, cal, at, zone, 'changes');
    if ((d.attendees ?? []).length > 0) noRoute('changes');
    const now = this.#clock.now();
    let body: string;
    if (key === null) body = wholeChanged(got.entry, d, now);
    else {
      const one = await this.#one(c, cal, got, key, zone);
      if (one === null || one.status === 'cancelled') throw notThere();
      body = oneChanged(got.entry, key, one, d, now);
    }
    await this.#client.change(c, 'PUT', got.url, { body, type: TYPE, is: got.etag });
    return this.get(c, cal, at.id, zone);
  }
  async remove(c: Credentials, cal: CalendarInfo, at: At): Promise<void> {
    const { got, key } = await this.#asLooked(c, cal, at, this.#zone(), 'deletes');
    const body = key === null ? null : oneTaken(got.entry, key, this.#clock.now());
    if (body === null) await this.#client.change(c, 'DELETE', got.url, { is: got.etag });
    else await this.#client.change(c, 'PUT', got.url, { body, type: TYPE, is: got.etag });
  }
  respond(): Promise<Answered> {
    return Promise.reject(
      new XinuError('unsupported', 'an invitation in this calendar is answered in its own app', {
        reason: 'no_route',
      }),
    );
  }
  /** A series that went as a whole had more in it than is known here. One of it, or an event alone, can come back. */
  canRestore(e: Pick<FoundEvent, 'seriesId' | 'recurrence'>): boolean {
    return e.seriesId === null || e.recurrence === undefined;
  }
  async restore(c: Credentials, cal: CalendarInfo, id: string, d: EventDraft, key: string, zone: string) {
    const parts = partsIn(id);
    if (parts.key === null)
      return (await this.made(c, cal, d, key, zone)) ?? this.create(c, cal, d, key, zone);
    const got = await this.#entry(c, cal, parts.name, zone);
    if (hasOthers(got.entry, got.named.me)) noRoute('puts back');
    const body = onePutBack(got.entry, parts.key, this.#clock.now());
    if (body !== null) await this.#client.change(c, 'PUT', got.url, { body, type: TYPE, is: got.etag });
    const back = await this.get(c, cal, id, zone);
    // It comes back as the series has it. What was its own is laid over it once more.
    const own: EventChanges = {
      ...(back.title === d.title ? {} : { title: d.title }),
      ...((back.location ?? '') === (d.location ?? '') ? {} : { location: d.location ?? '' }),
      ...((back.notes ?? '') === (d.notes ?? '') ? {} : { notes: d.notes ?? '' }),
      ...(JSON.stringify([back.start, back.end]) === JSON.stringify([d.start, d.end])
        ? {}
        : { start: d.start, end: d.end }),
    };
    return Object.keys(own).length === 0
      ? back
      : this.update(c, cal, { id, version: back.version }, own, zone);
  }

  /** The entry, if it is still the one that was looked at and nobody else is in it. */
  async #asLooked(c: Credentials, cal: CalendarInfo, at: At, zone: string, what: string) {
    const { name, key } = partsIn(at.id);
    const got = await this.#entry(c, cal, name, zone);
    // Without a mark of its version nobody can say whether it was changed, and nothing is written over it.
    if (got.etag === '')
      throw new XinuError('unsupported', 'this server does not say whether an event was changed meanwhile');
    if (got.etag !== at.version) throw new ChangedMeanwhile('event');
    if (hasOthers(got.entry, got.named.me)) noRoute(what);
    return { got, key };
  }
}

function gotOf(said: Said, text: string, url: URL, me: Me, zone: string): Got | null {
  if (text === '') return null;
  const etag = textOfProp(said, 'getetag');
  const entry = entryIn(text, zone);
  return entry === null
    ? null
    : { entry, named: { id: idOf(decoded(nameIn(url))), version: etag, me }, url, etag };
}
const nameIn = (url: URL): string => url.pathname.replace(/\/+$/, '').split('/').at(-1) ?? '';
/** One name for one action, so that a second try finds what the first has made. */
const nameFor = (key: string): string =>
  `xinu-${createHash('sha256').update(key).digest('hex').slice(0, 32)}.ics`;

function takesEvents(x: Said): boolean {
  const all = childrenIn(x.props.get('supported-calendar-component-set'), 'comp');
  return all.length === 0 || all.some((e) => e.attributes['name']?.toUpperCase() === 'VEVENT');
}
/** Null: the server does not say, and refuses what may not be. */
function privilegesIn(x: Said): Set<string> | null {
  const set = x.props.get('current-user-privilege-set');
  if (set === undefined) return null;
  return new Set(childrenIn(set, 'privilege').flatMap((p) => p.children.map((e) => e.name)));
}
function isOfOwner(x: Said, principal: string, base: string): boolean {
  const owners = [...hrefsIn(x.props.get('owner')), ...hrefsIn(x.props.get('owner-principal'))];
  return owners.every((o) => samePlace(o, principal, base)) && !isOfKind(x, 'shared');
}
function organiserIn(x: Said): string | undefined {
  const by = childIn(x.props.get('invite'), 'organizer');
  const [address] = hrefsIn(by).filter((h) => /^mailto:./i.test(h));
  const name = childIn(by, 'common-name')?.text.trim();
  return address === undefined ? (name === '' ? undefined : name) : decoded(address.slice(7)).toLowerCase();
}
function zoneOf(x: Said): string | null {
  const text = textOfProp(x, 'calendar-timezone');
  if (text === '') return null;
  try {
    const zone = componentsIn(text)
      .flatMap((c) => c.parts)
      .find((p) => p.name === 'VTIMEZONE');
    return zone === undefined ? null : zoneNamed(lineOf(zone, 'TZID')?.value ?? '');
  } catch {
    return null;
  }
}
