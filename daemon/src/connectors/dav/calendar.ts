import { createHash } from 'node:crypto';
import { othersFirst } from '../../clock.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { TooMuch, newBudget, requireSameDays } from '../calendar/recurrence.ts';
import { type TimeRange, isSameTime, zoneNamed } from '../calendar/time.ts';
import {
  ACCEPTED,
  type Answered,
  type At,
  type CalendarBackend,
  type CalendarInfo,
  type Calendars,
  type EventChanges,
  type EventDraft,
  type FoundEvent,
  type Listed,
  type Removed,
  type Seen,
  type Wrote,
} from '../calendar/types.ts';
import { whoseIs } from '../calendar/whose.ts';
import { CalledOff, Gone, KnownNumber, Unreadable } from '../calendar/became.ts';
import { NOBODY_SAYS, ofOwner } from '../calendar/seen.ts';
import { ProviderRefused } from '../shared/api-reader.ts';
import { ChangedMeanwhile, lookAfter, sameVersion } from '../shared/api-writer.ts';
import { type DavClient, decoded, isOfKind, readersOf, samePlace, textOfProp } from './client.ts';
import {
  type Entry,
  type Me,
  type Named,
  NotSaid,
  endsBefore,
  entryIn,
  eventsIn,
  fileIn,
  hasOthers,
  newFile,
  oneChanged,
  oneId,
  oneOf,
  oneTaken,
  uidOf,
  wholeChanged,
  wholeOf,
  withOneBack,
  workedOut,
} from './events.ts';
import { componentsIn, lineOf, saysTheSame } from './lines.ts';
import { type Said, childIn, childrenIn, hrefsIn, propfind, question, xmlText } from './xml.ts';

// Calendars over CalDAV (RFC 4791), as iCloud and most servers beside the two big suites have them.

const DAY_MS = 24 * 60 * 60_000;
const YEAR_MS = 366 * DAY_MS;
/** How far ahead the instances of a series are counted. */
const AHEAD_MS = 60 * YEAR_MS;
/** So far ahead a zone that has no known name has to be told, for an entry that is asked for by itself. */
const ENTRY_AHEAD_MS = 2 * YEAR_MS;
/** The longest look at once at a series that the server works out. */
const WORKED_OUT_MS = 2 * YEAR_MS;
/** What was read of a calendar is used again while its stamp stays the same, and never longer than this. */
const HELD_MS = 60 * 60_000;
const MOST_HELD = 40;
/** Entries that a server is asked to work out in one question. */
const AT_ONCE = 40;
/** So many entries are read at a stretch. */
const AT_A_TIME = 100;
/** What one entry may take of the work of a whole look, so that no single one takes it from the others. */
const FOR_ONE = 40_000;
const TYPE = 'text/calendar; charset=utf-8';
const CALENDARS = propfind([
  ...['d:resourcetype', 'd:displayname', 'd:owner', 'd:current-user-privilege-set', 'd:sync-token'],
  ...['d:share-access', 'c:supported-calendar-component-set', 'c:calendar-timezone', 's:getctag'],
  ...['s:invite', 's:publish-url', 'o:invite', 'o:owner-principal'],
]);

const notThere = (): XinuError => new XinuError('not_found', 'there is no such event in this account');
/** Not every server looks for an event by its number. */
class NotLookedFor extends Unreadable {
  constructor() {
    super('this server does not look for an event by its number');
  }
}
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
/** What was written, with the mark that the server gave it if it gave one. */
interface Sent {
  mark: string | null;
  body: string;
}
/**
 * Whether an entry is there as this change has left it. A server names the mark only of what it keeps to the letter; where it
 * names none, every line of the entry is compared with what was written.
 */
function isLeftBy(got: Got, { mark, body }: Sent): boolean {
  if (got.etag === '') return false;
  if (mark !== null) return got.etag === mark;
  const [ours] = componentsIn(body);
  return ours !== undefined && saysTheSame(got.entry.file, ours);
}
const hasUid = (e: Entry, uid: string): boolean => e.master !== null && uidOf(e.master) === uid;
interface Held {
  at: number;
  stamp: string;
  range: TimeRange;
  /** In which the times were read: that of the owner, and that of the calendar. */
  zones: string;
  listed: Listed;
}
/** An event is called by the name of its entry, and one of a series by its key behind that. */
export const idOf = (name: string): string => Buffer.from(name, 'utf8').toString('base64url');
function partsIn(id: string): { name: string; key: string | null } {
  const [, own = '', key] = /^([\w-]{1,1500})(?:\.(-?\d{1,16}|\d{4}-\d{2}-\d{2}))?$/.exec(id) ?? [];
  const name = Buffer.from(own, 'base64url').toString('utf8');
  if (name === '' || idOf(name) !== own || /^\.+$|[/\p{Cc}]/u.test(name)) throw notThere();
  return { name, key: key ?? null };
}

const momentOf = (key: string): number =>
  /^\d{4}-\d{2}-\d{2}$/.test(key) ? Date.parse(`${key}T00:00:00Z`) : Number(key);

export class DavCalendar implements CalendarBackend {
  readonly id = 'dav';
  readonly invites = false;
  readonly keepsDeleted = false;
  /** All of it stands in the file, as whoever wrote the invitation has put it there. */
  readonly vouches = { caller: false, answer: false };
  readonly numbersPerPlace = true;
  readonly #client: DavClient;
  readonly #clock: Pick<Clock, 'now'>;
  readonly #zone: () => string;
  readonly #held = new Map<string, Held>();

  /** `zone`: that of the owner, for the times in a calendar that name none. */
  constructor(client: DavClient, o: { clock: Pick<Clock, 'now'>; zone: () => string }) {
    [this.#client, this.#clock, this.#zone] = [client, o.clock, o.zone];
  }

  // -- The calendars

  async calendars(c: Credentials): Promise<Calendars> {
    try {
      return { calendars: await this.#calendars(c), all: true };
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      // The server has put them somewhere else since.
      this.#client.forget(c);
      return { calendars: await this.#calendars(c), all: true };
    }
  }
  async #calendars(c: Credentials): Promise<CalendarInfo[]> {
    const { principal } = await this.#client.home(c);
    const [all, usual] = [await this.#collections(c), await this.#usual(c)];
    return all.map(({ said: x, url }) => {
      const may = privilegesIn(x);
      const whose = ownersOf(x);
      const isShared = isOfKind(x, 'shared') || !whose.every((o) => samePlace(o, principal, url.href));
      const writable =
        may === null || may.has('all') || may.has('write') || (may.has('write-content') && may.has('bind'));
      const stamp = textOfProp(x, 'getctag') || textOfProp(x, 'sync-token');
      return {
        ...{ id: url.pathname, name: textOfProp(x, 'displayname') || decoded(nameIn(url)) },
        ...{
          timeZone: zoneOf(x),
          writable,
          isDefault: usual !== null && samePlace(usual, url.href, url.href),
        },
        ...whoseIs({
          isOwners: isShared ? false : whose.length === 0 ? null : true,
          ...{ owner: isShared ? (organiserIn(x) ?? '') : '', isOnePersons: !writable },
        }),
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
    if (cal.ofNobodySaid === true) return NOBODY_SAYS;
    return cal.owner === undefined ? readersOf(one.said, principal, one.url.href) : ofOwner(cal.owner);
  }

  // -- Reading

  async list(c: Credentials, cal: CalendarInfo, r: TimeRange, zone: string): Promise<Listed> {
    const { user, start } = this.#client.entered(c);
    const key = `${start.host} ${user} ${cal.id}`;
    const { stamp } = cal;
    const now = this.#clock.now();
    const zones = `${zone} ${daysOf(cal, zone)}`;
    const held = this.#held.get(key);
    const isSame =
      held !== undefined &&
      [held.stamp === stamp, held.zones === zones, now - held.at < HELD_MS].every(Boolean) &&
      held.range.start <= r.start &&
      held.range.end >= r.end;
    // A day more than was asked for, so that the look that comes every few minutes finds the same again.
    const range = stamp === undefined ? r : { start: r.start, end: r.end + DAY_MS };
    const listed = isSame ? held.listed : await this.#read(c, cal, range, zone);
    // What was not read whole is read again the next time.
    if (stamp !== undefined && !isSame && listed.all) {
      if (this.#held.size >= MOST_HELD) this.#held.clear();
      this.#held.set(key, { at: now, stamp, range, zones, listed });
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
    const look = newBudget();
    const o = { owners: zone, days: daysOf(cal, zone) };
    for (const [n, said] of all.entries()) {
      if (n > 0 && n % AT_A_TIME === 0) await othersFirst();
      if (said.status === 404) continue;
      const mine = newBudget(Math.min(FOR_ONE, look.left));
      const given = mine.left;
      try {
        // Some servers name the calendar itself among what is in it.
        if (samePlace(said.href, base.href, base.href)) continue;
        const url = this.#entryAt(c, said.href, base);
        const got = url === null ? null : gotOf(said, url, me, { ...o, asked: r, budget: mine });
        // One that lies elsewhere, or came without what is in it, is one that nobody has read.
        if (got === null) listed.all = false;
        else if (got !== 'other')
          try {
            listed.events.push(...eventsIn(got.entry, got.named, r));
          } catch (e) {
            if (!(e instanceof NotSaid || e instanceof TooMuch)) throw e;
            left.push(got);
          }
      } catch {
        // Whatever is wrong with it, it hides no other, and the calendar is not known whole. Nothing is asked in here.
        listed.all = false;
      }
      look.left -= given - Math.max(0, mine.left);
    }
    for (let n = 0; n < left.length; n += AT_ONCE) {
      const { events, all: isAll } = await this.#workedOut(c, base, left.slice(n, n + AT_ONCE), r);
      listed.events.push(...events);
      if (!isAll) listed.all = false;
    }
    return listed;
  }
  /** A way of repeating that nobody here can work out is left to the server (rule 33). */
  async #workedOut(c: Credentials, base: URL, all: readonly Got[], r: TimeRange): Promise<Listed> {
    const range = { start: r.start, end: Math.min(r.end, r.start + WORKED_OUT_MS) };
    const data = `<c:calendar-data><c:expand start="${utc(range.start)}" end="${utc(range.end)}"/></c:calendar-data>`;
    const said = await this.#multiget(c, base, all, data);
    const listed: Listed = { events: [], all: range.end === r.end };
    const answered = new Set<Got>();
    for (const x of said)
      try {
        const url = this.#entryAt(c, x.href, base);
        const got = all.find((g) => g.url.pathname === url?.pathname);
        const text = x.props.get('calendar-data')?.text ?? '';
        if (got === undefined || (text === '' && x.status !== 404)) continue;
        // One that has gone meanwhile makes nothing.
        if (text !== '') {
          const entry = { ...got.entry, budget: newBudget(FOR_ONE) };
          listed.events.push(...workedOut(text, got.named, entry));
        }
        answered.add(got);
      } catch {
        // It stays among those that nobody has answered.
      }
    if (answered.size < all.length) listed.all = false;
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
    return (await this.#looked(c, cal, id, zone)).event;
  }
  /** The event, with the whole entry that it stands in. */
  async #looked(
    ...[c, cal, id, zone]: [Credentials, CalendarInfo, string, string]
  ): Promise<{ got: Got; event: FoundEvent }> {
    const { name, key } = partsIn(id);
    const got = await this.#entry(c, cal, name, zone, key);
    const event = key === null ? wholeOf(got.entry, got.named) : await this.#one(c, cal, got, key);
    // The series is there and says itself that it does not come on that day.
    if (event === null) throw key === null ? notThere() : new Gone();
    // A cancelled exception removes this occurrence just as an EXDATE does. The series itself still exists.
    if (event.status === 'cancelled') throw key === null ? new CalledOff(event) : new Gone();
    return { got, event };
  }
  async #one(c: Credentials, cal: CalendarInfo, got: Got, key: string): Promise<FoundEvent | null> {
    try {
      return oneOf(got.entry, got.named, key);
    } catch (e) {
      if (!(e instanceof NotSaid || e instanceof TooMuch)) throw e;
    }
    const at = momentOf(key);
    const range = { start: at - DAY_MS, end: at + DAY_MS };
    const { events, all } = await this.#workedOut(c, await this.#place(c, cal), [got], range);
    const one = events.find((e) => e.id === oneId(got.named.id, key));
    if (one === undefined && !all)
      throw new XinuError('provider_error', 'the server did not say when this series comes');
    return one ?? null;
  }
  async #entry(
    ...[c, cal, name, zone, key = null]: [Credentials, CalendarInfo, string, string, (string | null)?]
  ): Promise<Got> {
    const base = await this.#place(c, cal);
    const url = new URL(encodeURIComponent(name), base);
    const [said] = await this.#multiget(c, base, [{ url }], '<c:calendar-data/>');
    if (said?.status === 404) throw notThere();
    const me = await this.#allOfMe(c);
    let got: Got | 'other' | null;
    try {
      const o = { owners: zone, days: daysOf(cal, zone), asked: { end: this.#until(key) } };
      got = said === undefined ? null : gotOf(said, url, me, o);
    } catch (e) {
      if (!(e instanceof NotSaid)) throw e;
      throw new Unreadable('this series was changed from one day on, which only its own app can show');
    }
    // An answer without the event in it does not say that there is none.
    if (got === null) throw new Unreadable('the server did not say what is in this event');
    if (got === 'other') throw notThere();
    return got;
  }
  /** An entry that is asked for by itself is read for what is ahead, and for the one of its series that is meant. */
  #until(key: string | null): number {
    const at = key === null ? 0 : momentOf(key);
    return Math.max(at, this.#clock.now()) + ENTRY_AHEAD_MS;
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
      if (e instanceof NotSaid || e instanceof TooMuch) return most;
      throw e;
    }
  }

  // -- Changing (rule 34)

  check(d: EventChanges, e: FoundEvent | null): void {
    if ((d.attendees ?? []).length > 0) noRoute('changes');
    if (e !== null && e.attendees.some((a) => a.isMe !== true)) noRoute('changes');
    requireSameDays(d, e);
  }
  async create(c: Credentials, cal: CalendarInfo, d: EventDraft, key: string, zone: string) {
    this.check(d, null);
    const [name] = namesFor(key);
    const url = new URL(name, await this.#place(c, cal));
    const body = newFile(d, name.replace(/\.ics$/, ''), this.#clock.now());
    try {
      const { mark } = await this.#client.change(c, 'PUT', url, { body, type: TYPE, none: true });
      return await this.#wrote(c, cal, idOf(name), zone, { mark, body });
    } catch (e) {
      // It is there already, made by an earlier try with the same key.
      throw e instanceof ChangedMeanwhile ? new KnownNumber() : e;
    }
  }
  /** The event right after a change of it, for the server has said no more than that it took it. */
  #wrote(c: Credentials, cal: CalendarInfo, id: string, zone: string, sent: Sent): Promise<Wrote> {
    return lookAfter('event', async () => {
      const { got, event } = await this.#looked(c, cal, id, zone);
      return { event, isOurs: isLeftBy(got, sent) };
    });
  }
  async made(c: Credentials, cal: CalendarInfo, _d: EventDraft, key: string, zone: string) {
    const names = namesFor(key);
    for (const name of names)
      try {
        return await this.get(c, cal, idOf(name), zone);
      } catch (e) {
        if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      }
    const [name, before] = names.map((n) => n.replace(/\.ics$/, '')) as [string, string];
    try {
      return await this.byRef(c, cal, name, zone);
    } catch (e) {
      if (!(e instanceof XinuError && e.code === 'not_found')) throw e;
      return this.byRef(c, cal, before, zone);
    }
  }
  /** Another program gives an entry a name of its own when it puts it into another calendar. Its number stays. */
  async byRef(c: Credentials, cal: CalendarInfo, uid: string, zone: string): Promise<FoundEvent> {
    const base = await this.#place(c, cal);
    let all: Said[];
    try {
      all = await this.#client.said(c, {
        ...{ method: 'REPORT', url: base, depth: 1 },
        body: question(
          'c:calendar-query',
          `<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:prop-filter name="UID"><c:text-match collation="i;octet">${xmlText(uid)}</c:text-match></c:prop-filter></c:comp-filter></c:comp-filter></c:filter>`,
        ),
      });
    } catch (e) {
      // Not every server looks for a number.
      if (e instanceof ProviderRefused || (e instanceof XinuError && e.code === 'unsupported'))
        throw new NotLookedFor();
      throw e;
    }
    const me = await this.#allOfMe(c);
    for (const said of all) {
      if (said.status === 404 || samePlace(said.href, base.href, base.href)) continue;
      const url = this.#entryAt(c, said.href, base);
      const o = { owners: zone, days: daysOf(cal, zone), asked: { end: this.#until(null) } };
      const got = url === null ? null : gotOf(said, url, me, o);
      if (got === null) throw new Unreadable();
      if (got === 'other' || !hasUid(got.entry, uid)) continue;
      const event = wholeOf(got.entry, got.named);
      if (event === null) throw new Unreadable();
      return event;
    }
    throw notThere();
  }
  async update(c: Credentials, cal: CalendarInfo, at: At, d: EventChanges, zone: string) {
    const { got, key } = await this.#asLooked(c, cal, at, zone, 'changes');
    if ((d.attendees ?? []).length > 0) noRoute('changes');
    const now = this.#clock.now();
    let body: string;
    if (key === null) body = wholeChanged(got.entry, d, now);
    else {
      const one = await this.#one(c, cal, got, key);
      if (one === null || one.status === 'cancelled') throw notThere();
      body = oneChanged(got.entry, key, one, d, now);
    }
    const { mark } = await this.#client.change(c, 'PUT', got.url, { body, type: TYPE, is: got.etag });
    return this.#wrote(c, cal, at.id, zone, { mark, body });
  }
  async remove(c: Credentials, cal: CalendarInfo, at: At): Promise<Removed> {
    const { got, key } = await this.#asLooked(c, cal, at, this.#zone(), 'deletes');
    const body = key === null ? null : oneTaken(got.entry, key, this.#clock.now());
    if (key === null || body === null) {
      const { status } = await this.#client.change(c, 'DELETE', got.url, { is: got.etag });
      return status === ACCEPTED ? { left: null, isSeen: false } : { left: '', isSeen: true };
    }
    const { mark, status } = await this.#client.change(c, 'PUT', got.url, { body, type: TYPE, is: got.etag });
    // A queued change can still name the old file. Let the next look verify this occurrence.
    if (status === ACCEPTED || mark === got.etag) return { left: null, isSeen: false };
    if (mark !== null) return { left: mark, isSeen: true };
    // It has said nothing of what it keeps now, so this look is what shows it.
    const left = await this.#entry(c, cal, partsIn(at.id).name, this.#zone(), key).catch(() => null);
    if (left === null) return { left: null, isSeen: false };
    if (isLeftBy(left, { mark, body })) return { left: left.etag, isSeen: true };
    // Somebody has written over it, and the one may be out of it all the same.
    const one = await this.#one(c, cal, left, key).catch(() => undefined);
    return { left: null, isSeen: one === null || one?.status === 'cancelled' };
  }
  respond(): Promise<Answered> {
    return Promise.reject(
      new XinuError('unsupported', 'an invitation in this calendar is answered in its own app', {
        reason: 'no_route',
      }),
    );
  }
  async restore(
    ...[c, cal, id, d, key, zone, left]: Parameters<CalendarBackend['restore']>
  ): Promise<FoundEvent> {
    const parts = partsIn(id);
    if (parts.key === null)
      try {
        return await this.made(c, cal, d, key, zone);
      } catch (e) {
        // The name of the new entry comes from the number as well, so the server itself takes no second one of it.
        if (!(e instanceof NotLookedFor || (e instanceof XinuError && e.code === 'not_found'))) throw e;
        return (await this.create(c, cal, d, key, zone)).event;
      }
    const got = await this.#entry(c, cal, parts.name, zone);
    if (hasOthers(got.entry, got.named.me)) noRoute('puts back');
    const now = this.#clock.now();
    const back = withOneBack(got.entry, parts.key, now);
    if (back === null) return this.get(c, cal, id, zone);
    // It goes into the series as the deletion has left it. What somebody has made of that since is another series.
    if (left === '' || got.etag !== left) throw new ChangedMeanwhile('event');
    // The series makes it as its rule says. What was its own is laid over it in the same writing, or a stop between two
    // writings would leave it there without that.
    const one = oneIn(back, got.named, parts.key);
    const own = one === null ? {} : ownOf(one, d);
    const body =
      one === null || Object.keys(own).length === 0
        ? fileIn(back)
        : oneChanged(back, parts.key, one, own, now);
    await this.#client.change(c, 'PUT', got.url, { body, type: TYPE, is: got.etag });
    return lookAfter('event', () => this.get(c, cal, id, zone));
  }

  /** The entry, if it is still the one that was looked at and nobody else is in it. */
  async #asLooked(c: Credentials, cal: CalendarInfo, at: At, zone: string, what: string) {
    const { name, key } = partsIn(at.id);
    const got = await this.#entry(c, cal, name, zone, key);
    sameVersion('event', got.etag, at.version);
    if (hasOthers(got.entry, got.named.me)) noRoute(what);
    return { got, key };
  }
}

/** Null: the server has not said what is in it. `other`: something that is no event, such as a task. */
function gotOf(
  said: Said,
  url: URL,
  me: Me,
  o: { owners: string } & Pick<Entry, 'days' | 'asked'> & Partial<Pick<Entry, 'budget'>>,
): Got | 'other' | null {
  const text = said.props.get('calendar-data')?.text ?? '';
  if (text === '') return null;
  const etag = textOfProp(said, 'getetag');
  const entry = entryIn(text, o.owners, o);
  return entry === null
    ? 'other'
    : { entry, named: { id: idOf(decoded(nameIn(url))), version: etag, me }, url, etag };
}
/** Where a whole day of this calendar begins. */
const daysOf = (cal: CalendarInfo, owners: string): string => cal.timeZone ?? owners;
/** One of a series, where the series can be worked out here. */
function oneIn(e: Entry, n: Named, key: string): FoundEvent | null {
  try {
    return oneOf(e, n, key);
  } catch (x) {
    if (x instanceof NotSaid || x instanceof TooMuch) return null;
    throw x;
  }
}
/** What an event had of its own beside what its series says. */
const ownOf = (one: FoundEvent, d: EventDraft): EventChanges => ({
  ...(one.title === d.title ? {} : { title: d.title }),
  ...((one.location ?? '') === (d.location ?? '') ? {} : { location: d.location ?? '' }),
  ...((one.notes ?? '') === (d.notes ?? '') ? {} : { notes: d.notes ?? '' }),
  ...(isSameTime(one.start, d.start) && isSameTime(one.end, d.end) ? {} : { start: d.start, end: d.end }),
});
const nameIn = (url: URL): string => url.pathname.replace(/\/+$/, '').split('/').at(-1) ?? '';
/**
 * The names of what one action makes, so that a second try finds what the first has made: the one that it gets now, and the
 * one that it got before. Guests see it as the number of the event, so it says nothing of a program (R-547).
 */
export function namesFor(key: string): [now: string, before: string] {
  const name = `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.ics`;
  return [name, `xinu-${name}`];
}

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
const ownersOf = (x: Said): string[] => [
  ...hrefsIn(x.props.get('owner')),
  ...hrefsIn(x.props.get('owner-principal')),
];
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
