import { createHash } from 'node:crypto';
import { ConnectionError } from '../../connections/oauth.ts';
import { findRow } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { AccountWork, type Under, type WorkParts, accountsOf, reasonIn } from '../shared/account-work.ts';
import { eachOf } from '../shared/api-reader.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { NotShown, lookAfter } from '../shared/api-writer.ts';
import { batchesOf } from './batches.ts';
import { KnownNumber, type Shown, SpentNumber, type Whereabouts, lookEverywhere, shownBy } from './became.ts';
import { isLater, isLike, showsChanges } from './like.ts';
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
  Removed,
  Response,
  Seen,
  Wrote,
} from './types.ts';
import { type Vouches, isOwners } from './whose.ts';

export type * from './types.ts';
export { SpentNumber, type Whereabouts } from './became.ts';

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
  /** Where the calendars go on of which there is more than one look reads, by their short names. */
  rest: Map<string, string>;
  /** Nothing is missing but what `rest` leads to. */
  isClean: boolean;
  /** So many were left out because the service does not say whose they are. */
  ofNobody: number;
  vouches: Vouches;
}
export interface Found {
  event: CalendarEvent;
  calendar: CalendarInfo;
  /** As the service has it, with nothing taken out: for code alone, and never for a text that anybody reads. */
  whole: FoundEvent;
}
/** For a change: who was said to see the calendar when it was agreed to. Undefined where nobody sees anything new. */
export type Agreed = Under & { seen?: Seen };

/**
 * When somebody is busy. `whole`: they are free in all the rest of the time that was asked for. `isMissing`: there is a
 * calendar of theirs that could not be read, and nothing that another account or the service says makes up for that.
 */
export interface Busy {
  busy: TimeRange[];
  whole: boolean;
  isMissing: boolean;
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
   * the owner's time, and starts nothing for them. `after`: the `rest` of an earlier look at this very range, which goes on
   * with those calendars alone.
   */
  list(
    a: Account,
    r: TimeRange,
    o: Under & {
      calendarIds?: readonly string[];
      whose?: 'mine' | 'own';
      isExact?: true;
      after?: ReadonlyMap<string, string>;
    } = {},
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
            (o.after?.has(tagOf(x.id)) ?? true) &&
            !(o.whose !== undefined && x.person !== undefined) &&
            !(o.whose === 'own' && !isOwners(x)),
        );
        const ofNobody = calendars.filter((x) => x.ofNobodySaid === true && !wanted.includes(x)).length;
        const names = new Map(wanted.map((x) => [x.id, this.#p.mask(x.name).text]));
        const nameOf = (x: CalendarInfo): string => names.get(x.id) ?? '';
        const partly = isAll ? [] : ['the list of its calendars'];
        const notWhole = new Set<string>();
        const look: Look = {
          ...{ events: [], failed: [], partly, names, notWhole, ofNobody },
          ...{ isListed: isAll, isWhole: isAll, vouches: b.vouches, rest: new Map(), isClean: isAll },
        };
        let denied: ConnectionError | undefined;
        for (let n = 0; n < wanted.length; n += AT_ONCE)
          await Promise.all(
            wanted.slice(n, n + AT_ONCE).map(async (cal) => {
              try {
                const tag = tagOf(cal.id);
                const { events, all, more } = await b.list(c, cal, wide, zone, o.after?.get(tag));
                if (!all) {
                  notWhole.add(cal.id);
                  look.partly.push(nameOf(cal));
                  look.isClean &&= more?.isClean === true;
                }
                if (more !== undefined) look.rest.set(tag, more.next);
                const isIn = o.isExact === true ? isOnTime : touches;
                // Keep each calendar together even when other calendars finish between batches.
                const shown: CalendarEvent[] = [];
                for await (const batch of batchesOf(events, c.signal))
                  for (const e of batch) if (isIn(e, r, zone)) shown.push(this.shown(a, cal, e));
                for (const e of shown) look.events.push(e);
              } catch (e) {
                if (isAccessRefusal(e, c)) denied = e;
                else if (!isOneCalendars(e, c)) throw e;
                notWhole.add(cal.id);
                look.failed.push(nameOf(cal));
                look.isClean = false;
              }
            }),
          );
        // Even an empty event list answers for a calendar. The calendar directory alone does not.
        if (denied !== undefined && look.failed.length === wanted.length) throw denied;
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
  /**
   * These events as they are now, each by its own id, for whoever is about to start work by them: in a long calendar that
   * says more than a look at all that is near. `gone`: it is not there any more, or no calendar of the owner's own has it.
   * `unsure`: nobody can say.
   */
  each(
    a: Account,
    ids: readonly string[],
    o?: Under,
  ): Promise<Map<string, CalendarEvent | 'gone' | 'unsure'>> {
    const zone = this.zone();
    return this.at(
      a,
      async (b, c) => {
        const { calendars, all } = await this.calendarsIn(a, b, c);
        let denied: ConnectionError | undefined;
        const one = async (id: string): Promise<CalendarEvent | 'gone' | 'unsure'> => {
          const cal = calendars.find((x) => id.startsWith(`${tagOf(x.id)}.`));
          if (cal === undefined) return all ? 'gone' : 'unsure';
          if (!isOwners(cal)) return cal.ofNobodySaid === true ? 'unsure' : 'gone';
          const found = await shownBy(() => b.get(c, cal, ownId({ id }), zone)).catch((e: unknown): Shown => {
            if (isAccessRefusal(e, c)) denied = e;
            else if (!isOneCalendars(e, c)) throw e;
            return { is: 'unreadable' };
          });
          if (found.is === 'there') return this.shown(a, cal, found.event);
          return found.is === 'unreadable' ? 'unsure' : 'gone';
        };
        const answers = await eachOf(ids, AT_ONCE, async (id) => [id, await one(id)] as const);
        // Only a readable event shows that the refusal need not hold for the whole account.
        if (denied !== undefined && !answers.some(([, event]) => typeof event === 'object')) throw denied;
        return new Map(answers);
      },
      o,
    );
  }
  /** When the owner is busy by this account. What was not read whole is named, for its time is not free. */
  async busy(
    a: Account,
    r: TimeRange,
    { but, ...o }: Under & { days: string; but?: (e: CalendarEvent) => boolean },
  ): Promise<Unread & { busy: TimeRange[] }> {
    const { events, failed, partly } = await this.list(a, r, { ...o, whose: 'mine' });
    const others = but === undefined ? events : events.filter((e) => !but(e));
    return { busy: joined(busyIn(others, o.days), r), failed, partly };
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
        const known = new Map<string, Omit<Busy, 'isMissing'>>();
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
        return new Map(
          [...known].map(([address, { busy, whole }]) => {
            const isMissing = !isListed || gaps.has(address);
            return [address, { busy, whole: whole && !isMissing, isMissing }];
          }),
        );
      },
      o,
    );
  }
  /**
   * The calendar where a new event goes: by its name or its id, or the one that the owner has as the usual one. Where the
   * service has not named them all, only an id is certain: one that is missing can be the usual one, or have the same name.
   */
  async placeIn(a: Account, b: CalendarBackend, c: Credentials, id?: string): Promise<CalendarInfo> {
    const { calendars: all, all: isAll } = await this.calendarsIn(a, b, c);
    const byId = all.find((x) => x.id === id);
    if (!isAll && byId === undefined) throw notWhole();
    const wanted = id?.trim().toLowerCase();
    const named = byId === undefined ? all.filter((x) => x.name.toLowerCase() === wanted) : [byId];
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

  /** `since`: no try with this key is older. `SpentNumber`: what one of them has made was deleted, so nothing is made. */
  create(
    ...[a, calendarId, d, key, { since, ...o } = {}]: [
      ...[Account, string, EventDraft, string],
      (Agreed & { since?: number })?,
    ]
  ): Promise<Wrote<CalendarEvent>> {
    return this.#into(a, calendarId, o, async (b, c, cal) => {
      try {
        return await b.create(c, cal, d, key, this.zone());
      } catch (e) {
        if (!(e instanceof KnownNumber)) throw e;
      }
      return this.#known(a, b, c, { cal, d, key, since });
    });
  }
  /** The event of an earlier try, once the service has said that it knows its number. */
  async #known(
    a: Account,
    b: CalendarBackend,
    c: Credentials,
    x: { cal: CalendarInfo; d: EventDraft; key: string; since: number | undefined },
  ): Promise<Wrote & { calendar: CalendarInfo }> {
    const at = await lookAfter('event', () => this.#madeIn(a, b, c, x));
    if (at.is === 'there') return { event: at.event, isOurs: false, calendar: at.calendar };
    // A conflicting creation may not be visible yet, even after a complete search.
    if (at.is !== 'gone' || at.unsearched.length > 0) throw new NotShown('event');
    throw new SpentNumber();
  }
  async update(
    ...[a, calendarId, at, d, o]: [Account, string, At, EventChanges, Agreed?]
  ): Promise<Wrote<CalendarEvent> & { isSeen: boolean }> {
    const wrote = await this.#into(a, calendarId, o, (b, c, cal) => b.update(c, cal, at, d, this.zone()));
    const { event } = wrote;
    return { ...wrote, isSeen: isLater(event, at.version) && showsChanges(event, d) };
  }
  remove(a: Account, calendarId: string, at: At, o?: Agreed): Promise<Removed> {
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
      const back = await b.restore(c, cal, id, d, key, this.zone(), left).catch(async (e: unknown) => {
        if (!(e instanceof KnownNumber)) throw e;
        return (await this.#known(a, b, c, { cal, d, key, since: undefined })).event;
      });
      // The service took it. That it is there again as it was is for the event itself to show.
      if (!this.isAs(back, d))
        throw new XinuError('provider_error', 'the event is there again, and not as it was before');
      return { event: back, isOurs: false };
    });
  }
  /** Looks for what a try with this key has made, in every calendar into which somebody can have put it since. */
  made(
    a: Account,
    calendarId: string,
    d: EventDraft,
    key: string,
    since?: number,
    o?: Under,
  ): Promise<Whereabouts> {
    return this.at(
      a,
      async (b, c) => this.#madeIn(a, b, c, { cal: await this.#seen(a, b, c, calendarId), d, key, since }),
      o,
    );
  }
  #madeIn(
    a: Account,
    b: CalendarBackend,
    c: Credentials,
    {
      cal: home,
      d,
      key,
      since,
    }: { cal: CalendarInfo; d: EventDraft; key: string; since: number | undefined },
  ): Promise<Whereabouts> {
    const look = (cal: CalendarInfo) => shownBy(() => b.made(c, cal, d, key, this.zone(), since));
    return this.#everywhere(a, b, c, home, look);
  }
  /** The event as its service has it, by the ids of the service, wherever it lies by now. */
  now(
    a: Account,
    calendarId: string,
    { id, ref }: { id: string; ref?: string },
    o?: Under,
  ): Promise<Whereabouts> {
    const zone = this.zone();
    return this.at(
      a,
      async (b, c) => {
        const look = async (cal: CalendarInfo, isHome: boolean): Promise<Shown> => {
          const byId = () => shownBy(() => b.get(c, cal, id, zone));
          const byRef = b.byRef?.bind(b);
          if (ref === undefined || byRef === undefined) return byId();
          if (isHome) {
            const here = await byId();
            // A missing file can have a new name in this same calendar. A missing occurrence in a
            // file that is still there already has a definite answer from the series.
            if (here.is !== 'absent') return here;
          }
          return shownBy(() => byRef(c, cal, ref, zone));
        };
        return this.#everywhere(a, b, c, await this.#seen(a, b, c, calendarId), look);
      },
      o,
    );
  }
  #everywhere(
    ...[a, b, c, home, look]: [
      ...[Account, CalendarBackend, Credentials, CalendarInfo],
      Parameters<typeof lookEverywhere>[0]['look'],
    ]
  ): Promise<Whereabouts> {
    const { leftOut = [] } = configOf(a);
    return lookEverywhere({
      ...{ home, look, rest: () => b.calendars(c) },
      isLeftOut: (cal) => leftOut.includes(cal.id),
      // The service has just answered for the account itself, so what it refuses here it refuses of this calendar.
      isOnes: (e) => isOneCalendars(e, c) || reasonIn(e) === 'more_access_needed',
      nameOf: (cal) => this.#p.mask(cal.name).text,
    });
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
    /** `calendar`: another one than that into which it was to go. */
    fn: (
      b: CalendarBackend,
      c: Credentials,
      cal: CalendarInfo,
    ) => Promise<Wrote & { calendar?: CalendarInfo }>,
  ): Promise<Wrote<CalendarEvent>> {
    return this.at(
      a,
      async (b, c) => {
        const cal = await this.#agreed(a, b, c, calendarId, o);
        const { event, isOurs, calendar = cal } = await fn(b, c, cal);
        return { event: this.shown(a, calendar, event), isOurs };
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

const isAccessRefusal = (e: unknown, c: Credentials): e is ConnectionError =>
  e instanceof ConnectionError && e.reason === 'more_access_needed' && c.signal?.aborted !== true;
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
/** For whoever goes on where they were: one that ended at the very moment of the last look is there still. */
const isOnTime = (e: FoundEvent, r: TimeRange): boolean =>
  e.startUtc < r.end && (e.endUtc >= r.start || e.startUtc >= r.start);
/** The id that the service gave, out of the one that a bot knows. */
export const ownId = (e: Pick<CalendarEvent, 'id'>): string => e.id.slice(9);
