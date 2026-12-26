import { createHash } from 'node:crypto';
import { findRow } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { AccountWork, type Under, type WorkParts, accountsOf, reasonIn } from '../shared/account-work.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { isLike } from './like.ts';
import { type TimeRange, daysMeet, joined, midnightOf } from './time.ts';
import { isWiderThan } from './seen.ts';
import type {
  Answered,
  At,
  CalendarBackend,
  CalendarConfig,
  CalendarEvent,
  CalendarInfo,
  Calendars,
  EventChanges,
  EventDraft,
  FoundEvent,
  Response,
  Seen,
  Wrote,
} from './types.ts';

export type * from './types.ts';

export interface CalendarParts extends WorkParts {
  backends: Readonly<Partial<Record<CalendarBackend['id'], CalendarBackend>>>;
  mask: MaskSecrets;
}
const DAY_MS = 24 * 60 * 60_000;
/** A look at more than this is two looks: nobody reads a year at once. */
export const LONGEST_MS = 370 * DAY_MS;
/** How many calendars of one account are asked at the same time. */
const AT_ONCE = 4;

export const configOf = (a: Pick<Account, 'config'>): CalendarConfig => a.config as unknown as CalendarConfig;

/** The name of a calendar inside the id of an event: short, and the same in every look. */
export const tagOf = (calendarId: string): string =>
  createHash('sha256').update(calendarId).digest('hex').slice(0, 8);
export const eventId = (calendarId: string, id: string): string => `${tagOf(calendarId)}.${id}`;
const notThere = (): XinuError => new XinuError('not_found', 'there is no such event in this account');

/** What nobody may take for all there is, by the names of the calendars. */
export interface Unread {
  /** These did not answer. */
  failed: string[];
  /** Of these some was read, and there is more. */
  partly: string[];
}
/** Everything of one look at an account. */
export interface Look extends Unread {
  events: CalendarEvent[];
  /** The names of its calendars, by their ids. */
  names: Map<string, string>;
  /** The ids of those of which nobody may take what was read for all there is. */
  notWhole: Set<string>;
  /** The service has named all the calendars that it has. */
  isListed: boolean;
  isWhole: boolean;
  /** So many were left out because the service does not say whose they are. */
  ofNobody: number;
}
export interface Found {
  event: CalendarEvent;
  calendar: CalendarInfo;
  /** As the service has it, with nothing taken out: for code alone, and never for a text that anybody reads. */
  whole: FoundEvent;
}
/** For a change: who was said to see the calendar when it was agreed to. Undefined where nobody sees anything new. */
export type Agreed = Under & { seen?: Seen };

/** When somebody is busy. `whole`: they are free in all the rest of the time that was asked for. */
export interface Busy {
  busy: TimeRange[];
  whole: boolean;
}

/** The calendars of the owner, at every service that they are connected to. */
export class CalendarConnector {
  readonly kind = 'calendar';
  readonly #p: CalendarParts;
  readonly #work: AccountWork;

  constructor(p: CalendarParts) {
    [this.#p, this.#work] = [p, new AccountWork(p)];
  }

  zone(): string {
    return this.#p.store().readTx(ownerZone);
  }
  accounts(space: string): Account[] {
    return this.#p.store().readTx((r) => accountsOf(r, 'calendar', space).filter((a) => this.#knows(a)));
  }
  /** One of this space. Whether another space has it is not told. */
  row(r: Reader, id: string, space?: string): Account {
    const a = findRow(r, id);
    if (a === null || !this.#knows(a) || (space !== undefined && a.space !== space))
      throw new XinuError('not_found', 'there is no such calendar account in this space');
    return a;
  }
  #knows(a: Account): boolean {
    return a.kind === 'calendar' && this.#p.backends[configOf(a).backend] !== undefined;
  }
  backend(a: Account): CalendarBackend {
    const backend = this.#p.backends[configOf(a).backend];
    if (backend === undefined) throw new XinuError('unsupported', 'nobody here reads this calendar');
    return backend;
  }

  /** One piece of work with the credentials of one account. */
  at<T>(a: Account, work: (b: CalendarBackend, c: Credentials) => Promise<T>, o: Under = {}): Promise<T> {
    const backend = this.backend(a);
    return this.#work.at(a, (c) => work(backend, c), o);
  }
  calendars(a: Account, o?: Under): Promise<Calendars> {
    return this.at(a, (b, c) => this.calendarsIn(a, b, c), o);
  }
  /** Those that the owner has not left out. */
  async calendarsIn(a: Account, b: CalendarBackend, c: Credentials): Promise<Calendars> {
    const { leftOut = [] } = configOf(a);
    const { calendars, all } = await b.calendars(c);
    return { calendars: calendars.filter((x) => !leftOut.includes(x.id)), all };
  }

  /**
   * The events of all its calendars that touch the range, in the order in which they begin. `whose`: `mine` leaves out those
   * of other people, and `own` everything that is not the owner's alone. `isExact`: a whole day too is where it begins in the
   * zone of its calendar, and not the day that the owner has then. One of which the service does not say whose it is takes
   * the owner's time, and starts nothing for them.
   */
  list(
    a: Account,
    r: TimeRange,
    o: Under & { calendarIds?: readonly string[]; whose?: 'mine' | 'own'; isExact?: true } = {},
  ): Promise<Look> {
    const zone = this.zone();
    // A whole day of a calendar on the other side of the world lies up to a day beside that of the owner.
    const wide = { start: r.start - DAY_MS, end: r.end + DAY_MS };
    return this.at(
      a,
      async (b, c) => {
        const { calendars, all: isAll } = await this.calendarsIn(a, b, c);
        const wanted = calendars.filter(
          (x) =>
            (o.calendarIds?.includes(x.id) ?? true) &&
            !(o.whose !== undefined && x.person !== undefined) &&
            !(o.whose === 'own' && (x.owner !== undefined || x.ofNobodySaid === true)),
        );
        const ofNobody = calendars.filter((x) => x.ofNobodySaid === true && !wanted.includes(x)).length;
        const names = new Map(wanted.map((x) => [x.id, this.#p.mask(x.name).text]));
        const nameOf = (x: CalendarInfo): string => names.get(x.id) ?? '';
        const partly = isAll ? [] : ['the list of its calendars'];
        const notWhole = new Set<string>();
        const look: Look = {
          ...{ events: [], failed: [], partly, names, notWhole, ofNobody },
          ...{ isListed: isAll, isWhole: isAll },
        };
        for (let n = 0; n < wanted.length; n += AT_ONCE)
          await Promise.all(
            wanted.slice(n, n + AT_ONCE).map(async (cal) => {
              try {
                const { events, all } = await b.list(c, cal, wide, zone);
                if (!all) {
                  notWhole.add(cal.id);
                  look.partly.push(nameOf(cal));
                }
                const isIn = o.isExact === true ? isWithin : touches;
                look.events.push(...events.filter((e) => isIn(e, r, zone)).map((e) => this.shown(a, cal, e)));
              } catch (e) {
                if (!isOneCalendars(e, c)) throw e;
                notWhole.add(cal.id);
                look.failed.push(nameOf(cal));
              }
            }),
          );
        look.isWhole &&= notWhole.size === 0;
        look.events.sort((x, y) => x.startUtc - y.startUtc || x.endUtc - y.endUtc);
        return look;
      },
      o,
    );
  }
  get(a: Account, id: string, o?: Under): Promise<Found> {
    return this.at(a, (b, c) => this.getIn(a, b, c, id), o);
  }
  async getIn(a: Account, b: CalendarBackend, c: Credentials, id: string): Promise<Found> {
    const [, tag, own = ''] = /^([0-9a-f]{8})\.(.+)$/s.exec(id) ?? [];
    const { calendars, all } = await this.calendarsIn(a, b, c);
    const calendar = calendars.find((x) => tagOf(x.id) === tag);
    if (calendar === undefined) throw all ? notThere() : notWhole();
    const whole = await b.get(c, calendar, own, this.zone());
    return { event: this.shown(a, calendar, whole), calendar, whole };
  }
  /** When the owner is busy by this account. What was not read whole is named, for its time is not free. */
  async busy(a: Account, r: TimeRange, o: Under & { days: string }): Promise<Unread & { busy: TimeRange[] }> {
    const { events, failed, partly } = await this.list(a, r, { ...o, whose: 'mine' });
    return { busy: joined(busyIn(events, o.days), r), failed, partly };
  }
  /**
   * When these people are busy, by every calendar of theirs that the owner may read and by what the service says. Whoever is
   * not in the answer lets the owner see nothing, which is never the same as free. All of a person is known only by the
   * service, or by the calendar that is called by their address: one of their others says nothing of the rest.
   */
  busyOf(a: Account, addresses: readonly string[], r: TimeRange, o?: Under): Promise<Map<string, Busy>> {
    const zone = this.zone();
    return this.at(
      a,
      async (b, c) => {
        const known = new Map<string, Busy>();
        const { calendars, all: isListed } = await this.calendarsIn(a, b, c);
        // Those of whom a calendar is known that nobody could read: whatever else is said of them, there may be more.
        const gaps = new Set<string>();
        for (const address of addresses)
          for (const cal of calendars.filter((x) => isAt(address, x.person ?? x.owner))) {
            const { events, all } = await b.list(c, cal, r, zone).catch((e: unknown) => {
              if (c.signal?.aborted === true || reasonIn(e) === 'expired') throw e;
              return { events: [], all: false };
            });
            const before = known.get(address);
            // What the service says of a person takes the place of the one that is called by their address, and of no other.
            const isMain = isAt(address, cal.id);
            if (!all && !isMain) gaps.add(address);
            known.set(address, {
              busy: [...(before?.busy ?? []), ...busyIn(events, zone)],
              whole: before?.whole === true || (all && isMain),
            });
          }
        const asked = addresses.filter((x) => known.get(x)?.whole !== true);
        const said =
          asked.length === 0
            ? undefined
            : await b.busyOf?.(c, asked, r).catch((e: unknown) => {
                // That others show nothing, or that this account cannot ask, is no trouble of the account.
                if (c.signal?.aborted === true || reasonIn(e) === 'expired') throw e;
                return undefined;
              });
        for (const [address, busy] of said ?? [])
          if (busy !== null)
            known.set(address, { busy: [...(known.get(address)?.busy ?? []), ...busy], whole: true });
        for (const [address, b] of known) b.whole &&= isListed && !gaps.has(address);
        return known;
      },
      o,
    );
  }
  /** The calendar where a new event goes: by its name or its id, or the one that the owner has as the usual one. */
  async placeIn(a: Account, b: CalendarBackend, c: Credentials, id?: string): Promise<CalendarInfo> {
    const { calendars: all } = await this.calendarsIn(a, b, c);
    const named = all.filter((x) => x.id === id || x.name.toLowerCase() === id?.trim().toLowerCase());
    if (named.length > 1)
      throw new XinuError('invalid_argument', 'several calendars of this account have this name', {
        ids: named.map((x) => x.id),
      });
    const place =
      id === undefined
        ? (all.find((x) => x.isDefault && x.writable) ?? all.find((x) => x.writable))
        : named[0];
    if (place === undefined)
      throw new XinuError('not_found', 'there is no such calendar in this account', {
        ids: all.filter((x) => x.writable).map((x) => x.id),
      });
    if (!place.writable)
      throw new XinuError('unsupported', 'the owner may only read this calendar', { ids: [place.id] });
    return place;
  }

  // -- What changes something. Only an approved action, or the owner's own Undo, comes here.

  create(
    ...[a, calendarId, d, key, o]: [Account, string, EventDraft, string, Agreed?]
  ): Promise<Wrote<CalendarEvent>> {
    return this.#into(a, calendarId, o, (b, c, cal) => b.create(c, cal, d, key, this.zone()));
  }
  update(
    ...[a, calendarId, at, d, o]: [Account, string, At, EventChanges, Agreed?]
  ): Promise<Wrote<CalendarEvent>> {
    return this.#into(a, calendarId, o, (b, c, cal) => b.update(c, cal, at, d, this.zone()));
  }
  /** The version of what it leaves, for `restore`, or null where nobody can say which that is. */
  remove(a: Account, calendarId: string, at: At, o?: Agreed): Promise<string | null> {
    return this.at(a, async (b, c) => b.remove(c, await this.#agreed(a, b, c, calendarId, o), at), o);
  }
  respond(
    a: Account,
    calendarId: string,
    at: At,
    r: Response,
    comment?: string,
    o?: Agreed,
  ): Promise<Answered> {
    return this.at(
      a,
      async (b, c) => b.respond(c, await this.#agreed(a, b, c, calendarId, o), at, r, comment, this.zone()),
      o,
    );
  }
  restore(
    a: Account,
    calendarId: string,
    id: string,
    d: EventDraft,
    { key, left, ...o }: Agreed & { key: string; left: string },
  ): Promise<Wrote<CalendarEvent>> {
    return this.#into(a, calendarId, o, async (b, c, cal) => {
      const back = await b.restore(c, cal, id, d, key, this.zone(), left);
      // The service took it. That it is there again as it was is for the event itself to show.
      if (!this.isAs(back, d))
        throw new XinuError('provider_error', 'the event is there again, and not as it was before');
      return { event: back, isOurs: false };
    });
  }
  /**
   * Looks for what an earlier try has made, in every calendar into which somebody can have put it since. It changes nothing.
   * Null: it lies in none of them. `unknown`: one of them was not looked through, so nobody can say.
   */
  made(
    a: Account,
    calendarId: string,
    d: EventDraft,
    key: string,
    since: number,
  ): Promise<CalendarEvent | null | 'unknown'> {
    return this.at(a, async (b, c) => {
      const place = await this.#seen(a, b, c, calendarId);
      const { calendars, all } = await b.calendars(c);
      const { leftOut = [] } = configOf(a);
      const others = calendars.filter((x) => x.id !== place.id && x.writable);
      let isWhole = all;
      for (const cal of [place, ...others]) {
        // Nobody reads one that the owner has left out, and so nobody knows what is in it.
        if (leftOut.includes(cal.id)) {
          isWhole = false;
          continue;
        }
        const found = await b.made(c, cal, d, key, this.zone(), since).catch((e: unknown) => {
          if (cal === place || !isOneCalendars(e, c)) throw e;
          return 'unknown' as const;
        });
        if (found !== null && found !== 'unknown') return this.shown(a, cal, found);
        if (found === 'unknown') isWhole = false;
      }
      return isWhole ? null : 'unknown';
    });
  }
  /** The event as its service has it, by the ids of the service. Null: it is not there. */
  now(a: Account, calendarId: string, id: string, o?: Under): Promise<FoundEvent | null> {
    return this.at(
      a,
      async (b, c) => {
        const cal = await this.#seen(a, b, c, calendarId);
        try {
          return await b.get(c, cal, id, this.zone());
        } catch (e) {
          if (e instanceof XinuError && e.code === 'not_found') return null;
          throw e;
        }
      },
      o,
    );
  }
  audience(a: Account, calendarId: string, o?: Under): Promise<{ name: string; seen: Seen }> {
    return this.at(
      a,
      async (b, c) => {
        const cal = await this.#calendar(a, b, c, calendarId);
        return { name: cal.name, seen: await b.audience(c, cal) };
      },
      o,
    );
  }

  async #into(
    a: Account,
    calendarId: string,
    o: Agreed | undefined,
    fn: (b: CalendarBackend, c: Credentials, cal: CalendarInfo) => Promise<Wrote>,
  ): Promise<Wrote<CalendarEvent>> {
    return this.at(
      a,
      async (b, c) => {
        const cal = await this.#agreed(a, b, c, calendarId, o);
        const { event, isOurs } = await fn(b, c, cal);
        return { event: this.shown(a, cal, event), isOurs };
      },
      o,
    );
  }
  async #calendar(a: Account, b: CalendarBackend, c: Credentials, id: string): Promise<CalendarInfo> {
    const { calendars, all } = await this.calendarsIn(a, b, c);
    const found = calendars.find((x) => x.id === id);
    if (found === undefined) throw all ? notThere() : notWhole();
    return found;
  }
  /** For a look: a calendar that this account does not show any more says nothing of what is in it. */
  async #seen(a: Account, b: CalendarBackend, c: Credentials, id: string): Promise<CalendarInfo> {
    try {
      return await this.#calendar(a, b, c, id);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found')
        throw new XinuError('tool_failed', 'this account does not show the calendar any more');
      throw e;
    }
  }

  /** The calendar, right before something is written there, if nobody else sees it than was agreed to. */
  async #agreed(
    a: Account,
    b: CalendarBackend,
    c: Credentials,
    id: string,
    o: Agreed | undefined,
  ): Promise<CalendarInfo> {
    const cal = await this.#calendar(a, b, c, id);
    if (o?.seen !== undefined && isWiderThan(await b.audience(c, cal), o.seen))
      throw new XinuError('conflict', 'others can see this calendar who could not when it was looked at');
    return cal;
  }

  /** As everybody here gets it: whatever lets somebody in is taken out of the text (rule 5). */
  shown(a: Account, cal: CalendarInfo, e: FoundEvent): CalendarEvent {
    const clean = (text: string): string => this.#p.mask(text).text;
    const texts = this.#cleaned(e);
    return {
      ...{ ...e, ...texts, id: eventId(cal.id, e.id), accountId: a.id, calendarId: cal.id },
      hidden: (['title', 'location', 'notes'] as const).filter((k) => texts[k] !== e[k]),
      attendees: e.attendees.map((x) => (x.name === undefined ? x : { ...x, name: clean(x.name) })),
    };
  }
  #cleaned(e: FoundEvent): Pick<FoundEvent, 'title' | 'location' | 'notes'> {
    return Object.fromEntries(
      (['title', 'location', 'notes'] as const).flatMap((k) => {
        const text = e[k];
        return text === undefined ? [] : [[k, this.#p.mask(text).text]];
      }),
    ) as Pick<FoundEvent, 'title' | 'location' | 'notes'>;
  }
  /** Whether an event has these values, as everybody here gets to see it. */
  isAs(e: FoundEvent, d: EventChanges): boolean {
    return isLike({ ...e, ...this.#cleaned(e) }, d);
  }
}

/** A calendar that is gone meanwhile, or that this account may not read any more, stops no other. */
const isOneCalendars = (e: unknown, c: Credentials): boolean =>
  e instanceof XinuError && ['not_found', 'provider_error'].includes(e.code) && c.signal?.aborted !== true;
const notWhole = (): XinuError =>
  new XinuError('provider_error', 'the service did not list every calendar of this account');
const isAt = (address: string, x: string | undefined): boolean => x?.toLowerCase() === address.toLowerCase();
/** Those that take time: not declined, not called off, and not shown as free (rule 4). `days`: where a day begins. */
const busyIn = (events: readonly FoundEvent[], days: string): TimeRange[] =>
  events
    .filter((e) => !e.isFree && e.status !== 'cancelled' && e.myResponse !== 'declined')
    .map((e) => ({
      start: e.start.kind === 'all_day' ? midnightOf(e.start.date, days) : e.startUtc,
      end: e.end.kind === 'all_day' ? midnightOf(e.end.date, days) : e.endUtc,
    }));
/** Whether an event lies in the range. A whole day goes by the days of the owner, and nothing moves it. */
function touches(e: FoundEvent, r: TimeRange, zone: string): boolean {
  if (e.start.kind === 'all_day' && e.end.kind === 'all_day')
    return daysMeet(e.start.date, e.end.date, r, zone);
  return isWithin(e, r);
}
const isWithin = (e: FoundEvent, r: TimeRange): boolean =>
  e.startUtc < r.end && (e.endUtc > r.start || e.startUtc >= r.start);
/** The id that the service gave, out of the one that a bot knows. */
export const ownId = (e: Pick<CalendarEvent, 'id'>): string => e.id.slice(9);
