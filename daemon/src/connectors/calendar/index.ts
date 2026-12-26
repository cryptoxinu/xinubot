import { createHash } from 'node:crypto';
import { findRow } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { AccountWork, type Under, type WorkParts, accountsOf, reasonIn } from '../shared/account-work.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { type TimeRange, daysMeet, joined, midnightOf } from './time.ts';
import { isWiderThan } from './seen.ts';
import type {
  Answered,
  At,
  CalendarBackend,
  CalendarConfig,
  CalendarEvent,
  CalendarInfo,
  EventChanges,
  EventDraft,
  FoundEvent,
  Response,
  Seen,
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
const tagOf = (calendarId: string): string =>
  createHash('sha256').update(calendarId).digest('hex').slice(0, 8);
export const eventId = (calendarId: string, id: string): string => `${tagOf(calendarId)}.${id}`;
const notThere = (): XinuError => new XinuError('not_found', 'there is no such event in this account');

/** Everything of one look at an account. `failed`: calendars that did not answer, by their names. */
export interface Look {
  events: CalendarEvent[];
  failed: string[];
  /** The names of its calendars, by their ids. */
  names: Map<string, string>;
}
export interface Found {
  event: CalendarEvent;
  calendar: CalendarInfo;
  /** As the service has it, with nothing taken out: for code alone, and never for a text that anybody reads. */
  whole: FoundEvent;
}
/** For a change: who was said to see the calendar when it was agreed to. Undefined where nobody sees anything new. */
export type Agreed = Under & { seen?: Seen };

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
  calendars(a: Account, o?: Under): Promise<CalendarInfo[]> {
    return this.at(a, (b, c) => this.calendarsIn(a, b, c), o);
  }
  /** Those that the owner has not left out. */
  async calendarsIn(a: Account, b: CalendarBackend, c: Credentials): Promise<CalendarInfo[]> {
    const { leftOut = [] } = configOf(a);
    return (await b.calendars(c)).filter((x) => !leftOut.includes(x.id));
  }

  /** The events of all its calendars that touch the range, in the order in which they begin. */
  list(
    a: Account,
    r: TimeRange,
    o: Under & { calendarIds?: readonly string[]; mine?: boolean } = {},
  ): Promise<Look> {
    const zone = this.zone();
    // A whole day of a calendar on the other side of the world lies up to a day beside that of the owner.
    const wide = { start: r.start - DAY_MS, end: r.end + DAY_MS };
    return this.at(
      a,
      async (b, c) => {
        const wanted = (await this.calendarsIn(a, b, c)).filter(
          (x) => (o.calendarIds?.includes(x.id) ?? true) && !(o.mine === true && x.person !== undefined),
        );
        const names = new Map(wanted.map((x) => [x.id, this.#p.mask(x.name).text]));
        const look: Look = { events: [], failed: [], names };
        for (let n = 0; n < wanted.length; n += AT_ONCE)
          await Promise.all(
            wanted.slice(n, n + AT_ONCE).map(async (cal) => {
              try {
                const { events, all } = await b.list(c, cal, wide, zone);
                if (!all) look.failed.push(cal.name);
                look.events.push(
                  ...events.filter((e) => touches(e, r, zone)).map((e) => this.shown(a, cal, e)),
                );
              } catch (e) {
                // One that is gone meanwhile, or that this account may not read any more, stops no other.
                const isIts = e instanceof XinuError && ['not_found', 'provider_error'].includes(e.code);
                if (!isIts || c.signal?.aborted === true) throw e;
                look.failed.push(cal.name);
              }
            }),
          );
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
    const calendar = (await this.calendarsIn(a, b, c)).find((x) => tagOf(x.id) === tag);
    if (calendar === undefined) throw notThere();
    const whole = await b.get(c, calendar, own, this.zone());
    return { event: this.shown(a, calendar, whole), calendar, whole };
  }
  /** When the owner is busy by this account. What did not answer is named, for its time is not free. */
  async busy(
    a: Account,
    r: TimeRange,
    o: Under & { days: string },
  ): Promise<{ busy: TimeRange[]; failed: string[] }> {
    const { events, failed } = await this.list(a, r, { ...o, mine: true });
    return { busy: joined(busyIn(events, o.days), r), failed };
  }
  /**
   * When these people are busy. A calendar of theirs that the owner may read says it; for the others the service is asked.
   * Whoever is not in the answer lets the owner see nothing, which is never the same as free.
   */
  busyOf(
    a: Account,
    addresses: readonly string[],
    r: TimeRange,
    o?: Under,
  ): Promise<Map<string, TimeRange[]>> {
    const zone = this.zone();
    return this.at(
      a,
      async (b, c) => {
        const known = new Map<string, TimeRange[]>();
        const asked: string[] = [];
        const calendars = await this.calendarsIn(a, b, c);
        for (const address of addresses) {
          const cal = calendars.find((x) => x.person?.toLowerCase() === address);
          const { events, all } =
            cal === undefined ? { events: [], all: false } : await b.list(c, cal, r, zone);
          if (all) known.set(address, busyIn(events, zone));
          else asked.push(address);
        }
        const said =
          asked.length === 0
            ? undefined
            : await b.busyOf?.(c, asked, r).catch((e: unknown) => {
                // That others show nothing, or that this account cannot ask, is no trouble of the account.
                if (c.signal?.aborted === true || reasonIn(e) === 'expired') throw e;
                return undefined;
              });
        for (const [address, busy] of said ?? []) if (busy !== null) known.set(address, busy);
        return known;
      },
      o,
    );
  }
  /** The calendar where a new event goes: by its name or its id, or the one that the owner has as the usual one. */
  async placeIn(a: Account, b: CalendarBackend, c: Credentials, id?: string): Promise<CalendarInfo> {
    const all = await this.calendarsIn(a, b, c);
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
        calendars: all.filter((x) => x.writable).map((x) => x.name),
      });
    if (!place.writable)
      throw new XinuError('unsupported', 'the owner may only read this calendar', { calendar: place.name });
    return place;
  }

  // -- What changes something. Only an approved action, or the owner's own Undo, comes here.

  create(a: Account, calendarId: string, d: EventDraft, key: string, o?: Agreed): Promise<CalendarEvent> {
    return this.#into(a, calendarId, o, (b, c, cal) => b.create(c, cal, d, key, this.zone()));
  }
  update(a: Account, calendarId: string, at: At, d: EventChanges, o?: Agreed): Promise<CalendarEvent> {
    return this.#into(a, calendarId, o, (b, c, cal) => b.update(c, cal, at, d, this.zone()));
  }
  remove(a: Account, calendarId: string, at: At, o?: Agreed): Promise<void> {
    return this.at(a, async (b, c) => b.remove(c, await this.#agreed(a, b, c, calendarId, o), at), o);
  }
  respond(
    a: Account,
    calendarId: string,
    at: At,
    r: Response,
    comment?: string,
    o?: Under,
  ): Promise<Answered> {
    return this.at(
      a,
      async (b, c) => b.respond(c, await this.#calendar(a, b, c, calendarId), at, r, comment, this.zone()),
      o,
    );
  }
  restore(
    a: Account,
    calendarId: string,
    id: string,
    d: EventDraft,
    key: string,
    o?: Agreed,
  ): Promise<CalendarEvent> {
    return this.#into(a, calendarId, o, (b, c, cal) => b.restore(c, cal, id, d, key, this.zone()));
  }
  /** Looks for what an earlier try has made. It changes nothing. */
  made(a: Account, calendarId: string, d: EventDraft, key: string): Promise<FoundEvent | null> {
    return this.at(a, async (b, c) =>
      b.made(c, await this.#calendar(a, b, c, calendarId), d, key, this.zone()),
    );
  }
  /** The event as its service has it, by the ids of the service. Null: it is not there. */
  now(a: Account, calendarId: string, id: string, o?: Under): Promise<FoundEvent | null> {
    return this.at(
      a,
      async (b, c) => {
        try {
          return await b.get(c, await this.#calendar(a, b, c, calendarId), id, this.zone());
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
    fn: (b: CalendarBackend, c: Credentials, cal: CalendarInfo) => Promise<FoundEvent>,
  ): Promise<CalendarEvent> {
    return this.at(
      a,
      async (b, c) => {
        const cal = await this.#agreed(a, b, c, calendarId, o);
        return this.shown(a, cal, await fn(b, c, cal));
      },
      o,
    );
  }
  async #calendar(a: Account, b: CalendarBackend, c: Credentials, id: string): Promise<CalendarInfo> {
    const found = (await this.calendarsIn(a, b, c)).find((x) => x.id === id);
    if (found === undefined) throw notThere();
    return found;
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
    const texts = Object.fromEntries(
      (['title', 'location', 'notes'] as const).flatMap((k) => {
        const text = e[k];
        return text === undefined ? [] : [[k, clean(text)]];
      }),
    ) as Pick<FoundEvent, 'title' | 'location' | 'notes'>;
    return {
      ...{ ...e, ...texts, id: eventId(cal.id, e.id), accountId: a.id, calendarId: cal.id },
      hidden: (['title', 'location', 'notes'] as const).filter((k) => texts[k] !== e[k]),
      attendees: e.attendees.map((x) => (x.name === undefined ? x : { ...x, name: clean(x.name) })),
    };
  }
}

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
  return e.startUtc < r.end && (e.endUtc > r.start || e.startUtc >= r.start);
}
/** The id that the service gave, out of the one that a bot knows. */
export const ownId = (e: Pick<CalendarEvent, 'id'>): string => e.id.slice(9);
