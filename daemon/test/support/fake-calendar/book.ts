import type { JsonObject } from '@xinu/proto';
import type { Person } from '../fake-auth/server.ts';

// A calendar as a service holds it, with arithmetic of its own: nothing here comes from the code that it tests.

/** `at` on the clock of `zone`, or a whole `date`, which begins there. */
export interface When {
  at?: string;
  zone?: string;
  date?: string;
  /** The very moment, where the clock alone does not say it. */
  moment?: number;
}
export interface Guest {
  address: string;
  name?: string;
  answer: 'none' | 'accepted' | 'declined' | 'tentative';
  /** A room or a thing, which is booked with the event. */
  room?: true;
}
/** How often it comes again. `days`: 1 is Monday. */
export interface Repeats {
  every: 'day' | 'week' | 'month';
  interval: number;
  days: number[];
  count?: number;
  /** The last day on which one may begin. */
  until?: string;
  /** As the service was told it. */
  said: unknown;
}
export interface Entry {
  id: string;
  calendar: string;
  title: string;
  start: When;
  end: When;
  place: string;
  notes: string;
  /** Whoever called it. */
  by: string;
  guests: Guest[];
  repeats?: Repeats;
  version: number;
  gone: boolean;
  free: boolean;
  online: boolean;
  hidesGuests: boolean;
  /** Files hang on it. */
  files: boolean;
  /** What Google calls the kind of an event. */
  kind: string;
  /** The number that Microsoft was given with it. */
  key?: string;
  /** When it was put in. */
  created: number;
  /** So many minutes before it the service reminds. Null: it does not. */
  reminder?: number | null;
  /** What the service says of it beside all this, in its own words. */
  more?: JsonObject;
  /** Of one that was moved or taken out of a series: the series, and when it would have been. */
  of?: { series: string; was: number };
}
export interface Cal {
  id: string;
  name: string;
  zone: string;
  role: 'owner' | 'writer' | 'reader';
  /** Whose it is, when it is not this person's own. */
  owner?: string;
  /** The service says nothing of whose it is. */
  hidesOwner?: true;
  usual: boolean;
  /** Who can see it beside its owner. */
  seenBy: { address: string; role: string }[];
}
/** One of a series, or an event that stands alone. */
export interface Shown extends Entry {
  startsAt: number;
  endsAt: number;
}

const DAY = 24 * 60 * 60_000;
/** Longer than any test looks. */
const MOST = 1500;

export const instantOf = (w: When, zone: string): number =>
  w.moment ??
  (w.at === undefined
    ? Temporal.PlainDate.from(w.date ?? '').toZonedDateTime(w.zone ?? zone)
    : Temporal.PlainDateTime.from(w.at).toZonedDateTime(w.zone ?? zone)
  ).epochMilliseconds;
const dayOf = (w: When): Temporal.PlainDate => Temporal.PlainDate.from(w.date ?? (w.at ?? '').slice(0, 10));
const on = (w: When, day: Temporal.PlainDate): When =>
  w.at === undefined ? { ...w, date: day.toString() } : { ...w, at: `${day.toString()}T${w.at.slice(11)}` };

/** What one person has at one service. */
/** One card in an address book. */
export interface Card {
  name: string;
  firm?: string;
  mails?: string[];
  phones?: string[];
  /** Microsoft has folders below the first one. */
  folder?: string;
  /** The ids of the groups that it is in at Google, and its categories at Microsoft. */
  groups?: string[];
  /** What its owner says of themselves in their profile, which Google adds. */
  inProfile?: string[];
}
/** A group at Google, or a folder at Microsoft, which can lie in another one. */
export interface CardGroup {
  id: string;
  name: string;
  /** Google's own, into which it puts people by itself. */
  system?: true;
  within?: string;
}

export class Book {
  /** Whoever the owner has saved. */
  readonly people: Card[] = [];
  readonly cardGroups: CardGroup[] = [];
  readonly person: Person;
  readonly calendars: Cal[] = [];
  readonly entries: Entry[] = [];
  /** Everybody who was written to about an event, as the service writes to them. */
  readonly mails: { to: string; about: string; what: 'invited' | 'changed' | 'called off' | 'answered' }[] =
    [];
  /** Numbers of events that are gone for good. A service gives none of them out again. */
  readonly taken = new Set<string>();
  /** Out of which calendars an event was put into another one, by its id. */
  readonly #left = new Map<string, Set<string>>();
  /** Entries on one page at the most. */
  page = 50;
  /** When others are busy, for those who let this person see it. */
  readonly others = new Map<string, { start: number; end: number }[]>();
  readonly #now: () => number;
  #n = 0;

  constructor(person: Person, zone: string, now: () => number) {
    [this.person, this.#now] = [person, now];
    this.calendar({ id: person.email, name: 'Personal', zone, usual: true });
  }

  calendar(c: Partial<Cal> & { name: string }): Cal {
    const made: Cal = {
      ...{
        id: `cal${this.calendars.length}@group.calendar.google.com`,
        zone: this.calendars[0]?.zone ?? 'UTC',
      },
      ...{ role: 'owner', usual: false, seenBy: [], ...c },
    };
    this.calendars.push(made);
    return made;
  }
  /** An event that is there already. What is left out is an hour of the owner's own in their usual calendar. */
  put(e: Partial<Entry> & { start: When }): Entry {
    const n = (this.#n += 1);
    const { start } = e;
    const made: Entry = {
      ...{ id: `event${n}`, calendar: this.calendars[0]?.id ?? '', title: `Event ${n}` },
      ...{ place: '', notes: '', by: this.person.email, guests: [], version: 1, gone: false },
      ...{
        free: false,
        online: false,
        hidesGuests: false,
        files: false,
        kind: 'default',
        created: this.#now(),
        end: hourAfter(start),
        ...e,
      },
    };
    this.entries.push(made);
    return made;
  }
  zoneOf(e: Pick<Entry, 'calendar'>): string {
    return this.calendars.find((c) => c.id === e.calendar)?.zone ?? 'UTC';
  }
  /** The entry with this id, or the one of a series that it names, `idOf` making the names of those. */
  find(id: string, idOf: (e: Entry, at: number) => string): Shown | null {
    for (const e of this.entries) {
      if (e.id === id) return this.shown(e);
      const one = e.repeats === undefined ? undefined : this.instances(e, idOf).find((x) => x.id === id);
      if (one !== undefined) return one;
    }
    return null;
  }
  shown(e: Entry): Shown {
    const zone = this.zoneOf(e);
    return { ...e, startsAt: instantOf(e.start, zone), endsAt: instantOf(e.end, zone) };
  }
  /** Every one of a series, those that were moved where they are now, and those that were taken out as `gone`. */
  instances(e: Entry, idOf: (e: Entry, at: number) => string): Shown[] {
    const r = e.repeats;
    if (r === undefined) return [this.shown(e)];
    const zone = this.zoneOf(e);
    const [first, last] = [dayOf(e.start), dayOf(e.end)];
    const length = first.until(last, { largestUnit: 'day' }).days;
    const all: Shown[] = [];
    for (const day of daysOf(first, r)) {
      const plain = { ...e, start: on(e.start, day), end: on(e.end, day.add({ days: length })) };
      const was = instantOf(plain.start, zone);
      const changed = this.entries.find((x) => x.of?.series === e.id && x.of.was === was);
      const one = { ...(changed ?? { ...plain, of: { series: e.id, was } }), id: idOf(e, was) };
      delete one.repeats;
      all.push(this.shown(one));
    }
    return all;
  }
  /** Everything of a calendar that touches this time, one by one. */
  between(calendar: string, from: number, to: number, idOf: (e: Entry, at: number) => string): Shown[] {
    return this.entries
      .filter((e) => e.calendar === calendar && e.of === undefined && !e.gone)
      .flatMap((e) => this.instances(e, idOf))
      .filter((e) => !e.gone && e.startsAt < to && e.endsAt > from)
      .sort((a, b) => a.startsAt - b.startsAt);
  }

  /** Lays a change over an event. Of one of a series this makes an entry of its own. */
  change(e: Shown, d: Partial<Entry>): Shown {
    const there = this.entries.find((x) =>
      e.of === undefined || e.repeats !== undefined
        ? x.id === e.id
        : x.of?.series === e.of.series && x.of.was === e.of.was,
    );
    if (there !== undefined) {
      Object.assign(there, d, { version: there.version + 1 });
      return this.shown(there);
    }
    const made = { ...e, ...d, version: e.version + 1 };
    this.entries.push(made);
    return this.shown(made);
  }
  /** Somebody puts it into another calendar. The service still knows its number in the first one. */
  move(e: Entry, to: Cal): void {
    const there = this.entries.find((x) => x.id === e.id) ?? e;
    this.#left.set(there.id, (this.#left.get(there.id) ?? new Set()).add(there.calendar));
    there.calendar = to.id;
  }
  hasLeft = (id: string, calendar: string): boolean => this.#left.get(id)?.has(calendar) === true;
  /** It was deleted so long ago, or so thoroughly, that the service says no more of it than that it is not there. */
  purge(e: Entry): void {
    const at = this.entries.findIndex((x) => x.id === e.id);
    if (at >= 0) this.entries.splice(at, 1);
    this.taken.add(e.id);
    if (e.key !== undefined) this.taken.add(e.key);
  }
  /** The service writes to these people. */
  tell(what: Book['mails'][number]['what'], about: string, to: readonly string[]): void {
    for (const one of to) if (one !== this.person.email) this.mails.push({ to: one, about, what });
  }
}

const hourAfter = (s: When): When =>
  s.at === undefined
    ? { ...s, date: dayOf(s).add({ days: 1 }).toString() }
    : { ...s, at: Temporal.PlainDateTime.from(s.at).add({ hours: 1 }).toString({ smallestUnit: 'minute' }) };

function* daysOf(first: Temporal.PlainDate, r: Repeats): Generator<Temporal.PlainDate> {
  const until = r.until === undefined ? null : Temporal.PlainDate.from(r.until);
  const monday = first.subtract({ days: first.dayOfWeek - 1 });
  const wanted = r.days.length === 0 ? [first.dayOfWeek] : [...r.days].sort();
  let given = 0;
  for (let n = 0; n < MOST; n += 1) {
    const step = n * r.interval;
    const days =
      r.every === 'day'
        ? [first.add({ days: step })]
        : r.every === 'month'
          ? [first.add({ months: step })].filter((d) => d.day === first.day)
          : wanted.map((d) => monday.add({ days: 7 * step + d - 1 }));
    for (const day of days) {
      if (Temporal.PlainDate.compare(day, first) < 0) continue;
      if (until !== null && Temporal.PlainDate.compare(day, until) > 0) return;
      if (r.count !== undefined && given >= r.count) return;
      given += 1;
      yield day;
    }
  }
}
export const DAY_MS = DAY;
