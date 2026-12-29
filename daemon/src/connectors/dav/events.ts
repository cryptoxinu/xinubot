import { XinuError } from '../../errors.ts';
import {
  type Budget,
  NotSaid,
  type Series,
  countOf,
  instancesOf,
  keyOf,
  newBudget,
  parseRule,
  ruleText,
  spend,
  startsAmong,
  TooMuch,
} from '../calendar/recurrence.ts';
import {
  type EventTime,
  type TimeRange,
  dayAfter,
  dayIn,
  instantOf,
  isSameTime,
  timedAt,
  utcOf,
} from '../calendar/time.ts';
import { Unreadable } from '../calendar/became.ts';
import { type Lasts, endAfter, lasting } from '../calendar/clock.ts';
import { isCalledByOwner } from '../calendar/whose.ts';
import type { Attendee, EventChanges, EventDraft, FoundEvent } from '../calendar/types.ts';
import {
  type Component,
  type Line,
  componentsIn,
  lineOf,
  linesOf,
  paramOf,
  plainLine,
  textFor,
  textIn,
  withLines,
  written,
} from './lines.ts';
import { type Years, zoneComponent, zoneIn } from './zones.ts';

export { NotSaid } from '../calendar/recurrence.ts';

const MINUTE_MS = 60_000;

// One entry of a calendar as a server keeps it: an event, or a series with everything that was changed in it.

/** Who the owner is in this account, in small letters. */
export type Me = readonly string[];
export interface Entry {
  file: Component;
  /** The event, or the one that a series is made of. Null: the owner was invited to single ones of a series. */
  master: Component | null;
  /** Those that were changed, by the key of the one that each stands for. */
  changed: Map<string, Component>;
  /** The zone of the owner, for a time that names none. */
  owners: string;
  /** The zone in which a whole day of this calendar begins. */
  days: string;
  budget: Budget;
  /** Of which time somebody asks. Without it that is the time of each event, and some years after it. */
  asked?: Asked;
}
/** `start`: left out where the time of the event itself counts, too. */
export interface Asked {
  start?: number;
  end: number;
}
type Reading = Pick<Entry, 'file' | 'owners' | 'asked'>;
/** So many years after an event the clocks of a zone that is not known by its name are looked at. */
const YEARS_AFTER = 5;
const DAY_MS = 24 * 60 * MINUTE_MS;
const yearOf = (at: number): number => new Date(at).getUTCFullYear();
/** A day more at each end, for a year begins at another moment on each clock. */
const yearsFor = (asked: Asked | undefined, year: number): Years => ({
  from: asked?.start === undefined ? year : yearOf(asked.start - DAY_MS),
  to: (asked === undefined ? year + YEARS_AFTER - 1 : yearOf(asked.end + DAY_MS)) + 1,
});
/** A file that names more zones than this is none that is read here. */
const MOST_ZONES = 60;

const unreadable = (): XinuError => new Unreadable();

/** The number that an event keeps in whichever calendar it is put. */
export const uidOf = (v: Component): string => lineOf(v, 'UID')?.value.trim() ?? '';

// -- Times

/** `VALUE=DATE` or its form says that it is a day. A time that names no zone is on the clock of whoever looks. */
function timeOf(value: string, line: Line | undefined, e: Reading): EventTime {
  const { file, owners } = e;
  const [, y, m, d, hh, mm, z] =
    /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(?:\d{2})?(Z)?)?$/.exec(value.trim()) ?? [];
  if (y === undefined || m === undefined || d === undefined) throw unreadable();
  const date = `${y}-${m}-${d}`;
  const time = (() => {
    if (hh === undefined || mm === undefined) return { kind: 'all_day', date } as const;
    const named = paramOf(line, 'TZID');
    const timeZone =
      z !== undefined
        ? 'UTC'
        : named === undefined
          ? owners
          : zoneIn(named, file, owners, yearsFor(e.asked, Number(y)));
    if (timeZone === null) throw unreadable();
    return { kind: 'timed', at: `${date}T${hh}:${mm}`, timeZone } as const;
  })();
  try {
    utcOf(time, owners);
  } catch {
    throw unreadable();
  }
  return time;
}
const timeIn = (c: Component, name: string, e: Reading): EventTime | null => {
  const line = lineOf(c, name);
  return line === undefined ? null : timeOf(line.value, line, e);
};
const timesIn = (c: Component, name: string, e: Reading): EventTime[] =>
  linesOf(c, name).flatMap((l) => l.value.split(',').map((v) => timeOf(v, l, e)));

const LONG = /^([+-])?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,8})S)?)?$/;
/** How long an event says it lasts: days, which are as long as the clocks make them, and seconds. Null: it does not. */
function lastingOf(c: Component): { days: number; seconds: number } | null {
  const said = lineOf(c, 'DURATION')?.value.trim() ?? '';
  if (said === '') return null;
  const [all, sign, weeks, days, hours, minutes, seconds] = LONG.exec(said) ?? [];
  if (all === undefined) throw unreadable();
  if (sign === '-') return { days: 0, seconds: 0 };
  const n = (text: string | undefined): number => Number(text ?? 0);
  return { days: n(weeks) * 7 + n(days), seconds: n(hours) * 3600 + n(minutes) * 60 + n(seconds) };
}
/** Those of a time that no clock here shows. */
const secondsIn = (c: Component, name: string): number =>
  Number(/T\d{4}(\d{2})/.exec(lineOf(c, name)?.value ?? '')?.[1] ?? 0);
const DAY_SECONDS = 86_400;
/** When it is over. Within a minute it lasts to the end of that one, for else its time would be free while it goes on. */
function endOf(c: Component, start: EventTime, e: Reading): EventTime {
  const said = timeIn(c, 'DTEND', e);
  if (start.kind === 'all_day') {
    const long = said === null ? lastingOf(c) : null;
    const days = (long?.days ?? 0) + Math.ceil((long?.seconds ?? 0) / DAY_SECONDS);
    const day = said?.kind === 'all_day' ? said.date : dayAfter(start.date, Math.max(1, days));
    // Some programs write the last day of an event in the place of the one after it.
    return { kind: 'all_day', date: day > start.date ? day : dayAfter(start.date) };
  }
  if (said?.kind === 'timed') {
    const [from, to] = [utcOf(start, e.owners), utcOf(said, e.owners)];
    if (to < from) return start;
    const more = to === from && secondsIn(c, 'DTEND') <= secondsIn(c, 'DTSTART') ? 0 : secondsIn(c, 'DTEND');
    return more === 0 ? said : timedAt(to + MINUTE_MS, said.timeZone);
  }
  const long = lastingOf(c);
  if (long === null || long.days + long.seconds === 0) return start;
  return endAfter(start, inMinutes(c, long));
}
const inMinutes = (c: Component, long: { days: number; seconds: number }): Lasts => ({
  ...{ days: long.days, minutes: Math.ceil((secondsIn(c, 'DTSTART') + long.seconds) / 60) },
});
/** What it says of days itself, for whoever works out when another one of it ends. Hours are the same by any clock. */
function lastsOf(c: Component): { lasts?: Lasts } {
  const [begins, ends] = [lineOf(c, 'DTSTART')?.value.trim() ?? '', lineOf(c, 'DTEND')];
  // On the clock of UTC a day is 24 hours, and there it is told on that of the owner.
  if (ends !== undefined || !/T\d+$/.test(begins)) return {};
  const long = lastingOf(c);
  return long === null || long.days === 0 ? {} : { lasts: inMinutes(c, long) };
}

// -- Reading

/** The event in a file, with whatever was changed in its series. Null: it holds something else, such as a task. */
export function entryIn(
  text: string,
  owners: string,
  { days = owners, budget = newBudget(), asked }: Partial<Pick<Entry, 'days' | 'budget' | 'asked'>> = {},
): Entry | null {
  const file = componentsIn(text).find((c) => c.name === 'VCALENDAR');
  if (file === undefined || file.parts.filter((p) => p.name === 'VTIMEZONE').length > MOST_ZONES)
    throw unreadable();
  const events = file.parts.filter((p) => p.name === 'VEVENT');
  if (events.length === 0) return null;
  const master = events.find((v) => lineOf(v, 'RECURRENCE-ID') === undefined) ?? null;
  const reading: Reading = { file, owners, ...(asked === undefined ? {} : { asked }) };
  const changed = new Map(
    events.flatMap((v) => {
      const line = lineOf(v, 'RECURRENCE-ID');
      if (line === undefined) return [];
      if (paramOf(line, 'RANGE') !== undefined) throw new NotSaid();
      return [[keyOf(timeOf(line.value, line, reading)), v] as const];
    }),
  );
  return { ...reading, master, changed, days, budget };
}
/** Days are taken out of this series, or put into it. */
const hasOwnDays = (master: Component): boolean =>
  ['EXDATE', 'RDATE'].some((name) => lineOf(master, name) !== undefined);
export const repeats = (e: Entry): boolean =>
  e.master?.lines.some((l) => ['RRULE', 'RDATE', 'EXRULE'].includes(l.name)) === true;

/** The series as arithmetic knows it. */
function seriesOf(e: Entry, master: Component): Series {
  const start = timeIn(master, 'DTSTART', e);
  if (start === null) throw unreadable();
  const rules = linesOf(master, 'RRULE');
  if (rules.length > 1 || lineOf(master, 'EXRULE') !== undefined) throw new NotSaid();
  if (linesOf(master, 'RDATE').some((l) => paramOf(l, 'VALUE') === 'PERIOD')) throw new NotSaid();
  for (const name of ['EXDATE', 'RDATE'])
    spend(
      e.budget,
      linesOf(master, name).reduce((n, l) => n + l.value.split(',').length, 0),
    );
  let rule;
  try {
    // Without a rule it comes on its first day, and on those that are named.
    rule = parseRule(rules[0]?.value ?? 'FREQ=DAILY;COUNT=1');
  } catch {
    throw new NotSaid();
  }
  const except = new Set([...timesIn(master, 'EXDATE', e).map(keyOf), ...e.changed.keys()]);
  const span = { start, end: endOf(master, start, e), ...lastsOf(master) };
  return { ...span, rule, except, also: timesIn(master, 'RDATE', e) };
}

const ANSWERS: Readonly<Record<string, Attendee['response']>> = {
  ...{ ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative' },
};
function addressOf(l: Line | undefined): string {
  const value = l?.value.trim() ?? '';
  return (/^mailto:(.+)$/i.exec(value)?.[1] ?? paramOf(l, 'EMAIL') ?? '').trim();
}
const isRoom = (l: Line): boolean => /^(?:ROOM|RESOURCE)$/i.test(paramOf(l, 'CUTYPE') ?? '');
/** `id`: how the entry is called. */
export interface Named {
  id: string;
  version: string;
  me: Me;
}
function eventOf(
  v: Component,
  e: Entry,
  n: Named,
  at: {
    id: string;
    seriesId: string | null;
    start: EventTime;
    end: EventTime;
    rule?: string;
    fixedDays?: true;
    comesBack: boolean;
  },
): FoundEvent {
  const text = (name: string): string => textIn(lineOf(v, name)?.value ?? '').trim();
  const optional = <K extends string>(key: K, value: string): Partial<Record<K, string>> =>
    value === '' ? {} : ({ [key]: value } as Record<K, string>);
  const isMe = (address: string): boolean => n.me.includes(address.toLowerCase());
  const organiser = addressOf(lineOf(v, 'ORGANIZER'));
  const guests = linesOf(v, 'ATTENDEE').filter((l) => !isRoom(l));
  const attendees = guests.flatMap((l): Attendee[] => {
    const address = addressOf(l);
    if (address === '') return [];
    const response = ANSWERS[(paramOf(l, 'PARTSTAT') ?? '').toUpperCase()] ?? 'none';
    return [
      {
        ...{ address, response, ...optional('name', paramOf(l, 'CN') ?? '') },
        ...(isMe(address) ? { isMe: true as const } : {}),
      },
    ];
  });
  const rooms = linesOf(v, 'ATTENDEE')
    .filter(isRoom)
    .map((l) => paramOf(l, 'CN') ?? (addressOf(l) || 'a room'));
  const caller = lineOf(v, 'ORGANIZER') === undefined ? null : isMe(organiser) ? 'owner' : 'other';
  const isMine = isCalledByOwner(caller, guests.length);
  const status = text('STATUS').toUpperCase();
  const richer = [...(['location', 'notes'] as const).filter((k) => isRicher(v, k)), ...finerIn(v, at.start)];
  const mine = attendees.find((a) => a.isMe);
  return {
    ...{ id: at.id, seriesId: at.seriesId, version: n.version, title: text('SUMMARY') },
    ...optional('ref', uidOf(v)),
    ...{ start: at.start, end: at.end, ...lastsOf(v) },
    ...{ startUtc: utcOf(at.start, e.days), endUtc: utcOf(at.end, e.days) },
    ...{ ...optional('location', text('LOCATION')), ...optional('notes', text('DESCRIPTION')) },
    ...{ ...optional('organiser', organiser), isMine, attendees, rooms },
    // Somebody without an address is somebody all the same.
    attendeesKnown: attendees.length === guests.length,
    ...(isMine || mine === undefined ? {} : { myResponse: mine.response }),
    ...optional('recurrence', at.rule ?? ''),
    status: status === 'CANCELLED' ? 'cancelled' : status === 'TENTATIVE' ? 'tentative' : 'confirmed',
    isFree: text('TRANSP').toUpperCase() === 'TRANSPARENT',
    ...(at.comesBack ? { comesBack: true as const } : {}),
    ...(at.fixedDays === true ? { fixedDays: true as const } : {}),
    ...(richer.length === 0 ? {} : { richer }),
  };
}

/** What `EventDraft` says of an event, and what is written anew with each one. */
const SAID_AGAIN: ReadonlySet<string> = new Set([
  ...['UID', 'DTSTAMP', 'CREATED', 'LAST-MODIFIED', 'SEQUENCE', 'SUMMARY', 'LOCATION', 'DESCRIPTION'],
  ...['DTSTART', 'DTEND', 'DURATION', 'X-MOZ-GENERATION', 'X-APPLE-CREATOR-IDENTITY'],
  'X-APPLE-CREATOR-TEAM-IDENTITY',
]);
/** What an event is that says nothing of it. */
const USUAL: Readonly<Record<string, string>> = {
  ...{ STATUS: 'CONFIRMED', TRANSP: 'OPAQUE', CLASS: 'PUBLIC', PRIORITY: '0' },
};
const PLAIN_PARAMS: ReadonlySet<string> = new Set(['TZID', 'VALUE', 'LANGUAGE']);
const OF_SERIES = ['RRULE', 'RDATE', 'EXDATE', 'RECURRENCE-ID'];
/** Whether an event says nothing that would be lost when it is made anew: no reminder, no colour, nobody and no file. */
const isPlain = (v: Component, more: readonly string[] = []): boolean =>
  v.parts.length === 0 &&
  v.lines.every(
    (l) =>
      (SAID_AGAIN.has(l.name) || more.includes(l.name) || USUAL[l.name] === l.value.trim().toUpperCase()) &&
      l.params.every(([name]) => PLAIN_PARAMS.has(name)) &&
      // On no clock it begins somewhere else for everybody, and seconds are not told here.
      (!/^DT(?:START|END)$/.test(l.name) || /^\d{8}(?:T\d{4}00(?:Z)?)?$/.test(l.value.trim())) &&
      (!/^DT(?:START|END)$/.test(l.name) ||
        !/^\d{8}T\d{6}$/.test(l.value.trim()) ||
        paramOf(l, 'TZID') !== undefined),
  ) &&
  (lastingOf(v)?.seconds ?? 0) % 60 === 0;
/** Other programs write the same place and the same text once more in ways of their own, and a change takes those away. */
const TWICE = {
  location: ['LOCATION', 'GEO', 'X-APPLE-STRUCTURED-LOCATION'],
  notes: ['DESCRIPTION', 'X-ALT-DESC'],
} as const;
const isRicher = (v: Component, k: keyof typeof TWICE): boolean => {
  const [plain, ...others] = TWICE[k];
  return (
    others.some((name) => lineOf(v, name) !== undefined) ||
    lineOf(v, plain)?.params.some(([name]) => !PLAIN_PARAMS.has(name)) === true
  );
};
/** Those of its times that have seconds, which nobody is told here. */
function finerIn(v: Component, start: EventTime): ('start' | 'end')[] {
  if (start.kind === 'all_day') return [];
  const isEnd = secondsIn(v, 'DTEND') !== 0 || (lastingOf(v)?.seconds ?? 0) % 60 !== 0;
  return [
    ...(secondsIn(v, 'DTSTART') === 0 ? [] : (['start'] as const)),
    ...(isEnd ? (['end'] as const) : []),
  ];
}
/** One of a series comes back when the series has it again as its rule makes it, with what was its own laid over it. */
const oneComesBack = (e: Entry, own: Component | undefined): boolean =>
  e.master !== null &&
  (own === undefined || (isPlain(e.master, OF_SERIES) && isPlain(own, OF_SERIES) && isSaid(e, e.master)));
/** Whether the series can be worked out here at all. */
function isSaid(e: Entry, master: Component): boolean {
  try {
    return seriesOf(e, master).rule.interval > 0;
  } catch {
    return false;
  }
}

/** The rule as it is shown and changed. One that nobody here can say stands there as the server has it. */
function ruleIn(master: Component): string {
  const all = linesOf(master, 'RRULE').map((l) => l.value.trim());
  if (all.length === 0) return 'RRULE:FREQ=DAILY;COUNT=1';
  try {
    return all.length === 1 ? ruleText(parseRule(all[0] ?? '')) : all.map((r) => `RRULE:${r}`).join('\n');
  } catch {
    return all.map((r) => `RRULE:${r}`).join('\n');
  }
}
/** A single event: a time in UTC is told on the clock of the owner. A series goes on in its own zone. */
const onClock = (t: EventTime, owners: string): EventTime =>
  t.kind === 'timed' && t.timeZone === 'UTC' ? timedAt(utcOf(t, owners), owners) : t;
function shownTimes(start: EventTime, end: EventTime, owners: string): [EventTime, EventTime] {
  const from = onClock(start, owners);
  return [from, onClock(end, from.kind === 'timed' ? from.timeZone : owners)];
}

/** The event itself, or the one that the series is made of. */
export function wholeOf(e: Entry, n: Named): FoundEvent | null {
  if (e.master === null) return null;
  const start = timeIn(e.master, 'DTSTART', e);
  if (start === null) throw unreadable();
  const end = endOf(e.master, start, e);
  if (repeats(e))
    return eventOf(e.master, e, n, {
      ...{ id: n.id, seriesId: n.id, start, end, rule: ruleIn(e.master), comesBack: false },
      ...(e.changed.size > 0 || hasOwnDays(e.master) ? { fixedDays: true as const } : {}),
    });
  const [from, to] = shownTimes(start, end, e.owners);
  const comesBack = isPlain(e.master) && e.changed.size === 0;
  return eventOf(e.master, e, n, { id: n.id, seriesId: null, start: from, end: to, comesBack });
}

/** An event as a file tells it that came with a mail. It stands in no calendar. */
export interface SaidEvent {
  title: string;
  place: string;
  notes: string;
  start: EventTime;
  /** Null: it names none. */
  end: EventTime | null;
  /** Those of its times that name no zone, so that they are on the clock of the place that they are about. */
  onItsClock: ('start' | 'end')[];
  isOff: boolean;
}
/** The single events of a file, in its order. What comes again and again was not booked, and is left out. */
export function saidEvents(text: string, most: number): SaidEvent[] {
  const file = componentsIn(text).find((c) => c.name === 'VCALENDAR');
  if (file === undefined || file.parts.filter((p) => p.name === 'VTIMEZONE').length > MOST_ZONES)
    throw unreadable();
  const isAllOff = lineOf(file, 'METHOD')?.value.trim().toUpperCase() === 'CANCEL';
  const e: Reading = { file, owners: 'UTC' };
  const events = file.parts.filter((v) => v.name === 'VEVENT' && lineOf(v, 'RRULE') === undefined);
  return events.slice(0, most).map((v) => {
    const start = timeIn(v, 'DTSTART', e);
    if (start === null) throw unreadable();
    const said = (name: string): string => textIn(lineOf(v, name)?.value ?? '').trim();
    const hasEnd = lineOf(v, 'DTEND') !== undefined || lineOf(v, 'DURATION') !== undefined;
    const isFloating = (l: Line | undefined): boolean =>
      l !== undefined && paramOf(l, 'TZID') === undefined && !/z$/i.test(l.value.trim());
    const begins = lineOf(v, 'DTSTART');
    return {
      ...{ title: said('SUMMARY'), place: said('LOCATION'), notes: said('DESCRIPTION') },
      ...{ start, end: hasEnd ? endOf(v, start, e) : null },
      onItsClock: [
        ...(isFloating(begins) ? (['start'] as const) : []),
        ...(isFloating(lineOf(v, 'DTEND') ?? begins) ? (['end'] as const) : []),
      ],
      isOff: isAllOff || said('STATUS').toUpperCase() === 'CANCELLED',
    };
  });
}
export const oneId = (id: string, key: string): string => `${id}.${key}`;

/** Those of an entry that touch the range: each of a series, those that were moved where they are now. */
export function eventsIn(e: Entry, n: Named, range: TimeRange): FoundEvent[] {
  const isIn = (x: FoundEvent): boolean =>
    x.status !== 'cancelled' &&
    x.startUtc < range.end &&
    (x.endUtc > range.start || x.startUtc >= range.start);
  if (e.master !== null && !repeats(e))
    return [wholeOf(e, n)].flatMap((x) => (x !== null && isIn(x) ? [x] : []));
  const seriesId = e.master === null ? null : n.id;
  const { master } = e;
  const plain =
    master === null
      ? []
      : instancesOf(seriesOf(e, master), range, e.days, { budget: e.budget, isStrict: true }).map((i) =>
          eventOf(master, e, n, {
            ...{ id: oneId(n.id, i.key), seriesId, start: i.start, end: i.end },
            comesBack: true,
          }),
        );
  return [...plain, ...changedIn(e, n, seriesId)].filter(isIn);
}
function changedIn(e: Entry, n: Named, seriesId: string | null): FoundEvent[] {
  return [...e.changed].map(([key, v]) => {
    const start = timeIn(v, 'DTSTART', e);
    if (start === null) throw unreadable();
    const [from, to] = shownTimes(start, endOf(v, start, e), e.owners);
    return eventOf(v, e, n, {
      ...{ id: oneId(n.id, key), seriesId, start: from, end: to, comesBack: oneComesBack(e, v) },
    });
  });
}
/** Whether the series is known to be over by then. One without an end never is. */
export function endsBefore(e: Entry, at: number): boolean {
  if (e.master === null || !repeats(e)) return true;
  const s = seriesOf(e, e.master);
  return (
    s.also.every((t) => utcOf(t, e.days) < at) && (countOf(s.rule, s.start, s.end, MOST)?.end ?? at) < at
  );
}
/** Of one series, to find out when it ends. */
const MOST = 2000;
/** What a server has worked out itself of an entry: every one of a series as an event of its own, in UTC. */
export function workedOut(text: string, n: Named, of: Entry): FoundEvent[] {
  const isSeries = repeats(of);
  const e = entryIn(text, of.owners, of);
  if (e === null) return [];
  if (repeats(e)) throw new NotSaid();
  const first = e.master === null ? [] : [wholeOf(e, n)].flatMap((x) => x ?? []);
  // The one on the day of the series itself comes without saying which it is.
  const named = first.map((x) => ({
    ...x,
    ...(isSeries ? { id: oneId(n.id, keyOf(x.start)), seriesId: n.id } : {}),
  }));
  return [...named, ...changedIn(e, n, isSeries ? n.id : null)]
    .filter((x) => x.status !== 'cancelled')
    .map((x) => {
      const one = { ...x };
      delete one.comesBack;
      const key = x.id.slice(n.id.length + 1);
      return oneComesBack(of, of.changed.get(key)) ? { ...one, comesBack: true } : one;
    });
}
/** One of a series by its key, wherever it was moved. */
export function oneOf(e: Entry, n: Named, key: string): FoundEvent | null {
  const there = changedIn(e, n, e.master === null ? null : n.id).find((x) => x.id === oneId(n.id, key));
  if (there !== undefined) return there;
  if (e.master === null) return null;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(key) ? utcOf({ kind: 'all_day', date: key }, e.days) : Number(key);
  return eventsIn(e, n, { start, end: start + 1 }).find((x) => x.id === oneId(n.id, key)) ?? null;
}

// -- Writing

const stamp = (at: number): string => `${new Date(at).toISOString().slice(0, 19).replaceAll(/[-:]/g, '')}Z`;
const compact = (at: string): string => `${at.replaceAll(/[-:]/g, '')}00`;
function timeLine(name: string, t: EventTime): Line {
  if (t.kind === 'all_day') return plainLine(name, t.date.replaceAll('-', ''), [['VALUE', ['DATE']]]);
  if (t.timeZone === 'UTC') return plainLine(name, `${compact(t.at)}Z`);
  // A clock alone would mean the first of the two.
  if (t.second === true) return plainLine(name, stamp(utcOf(t, 'UTC')));
  return plainLine(name, compact(t.at), [['TZID', [t.timeZone]]]);
}
/** The end of a rule is a day where the event is one, and else a moment. */
function ruleFor(text: string, start: EventTime): Line {
  const rule = parseRule(text);
  const { until } = rule;
  if (until === undefined) return plainLine('RRULE', ruleText(rule).slice(6));
  const day = `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}`;
  let last = until;
  if (start.kind === 'all_day') last = until.slice(0, 8);
  else if (until.length === 8) last = stamp(instantOf(`${day}T23:59`, start.timeZone));
  else if (!until.endsWith('Z'))
    last = stamp(instantOf(`${day}T${until.slice(9, 11)}:${until.slice(11, 13)}`, start.timeZone));
  return plainLine('RRULE', ruleText({ ...rule, until: last }).slice(6));
}
const maybe = (name: string, text: string): Line[] => (text === '' ? [] : [plainLine(name, textFor(text))]);

/** One that says itself how many days it lasts goes on saying that, for as long as it does. */
function endLines(v: Component, start: EventTime, end: EventTime): Record<string, Line[]> {
  const { lasts } = lastsOf(v);
  const isKept =
    lasts !== undefined &&
    start.kind === 'timed' &&
    // On the clock of UTC a day would mean another length.
    timeLine('DTSTART', start).params.length > 0 &&
    isSameTime(endAfter(start, lasts), end);
  return isKept ? { DTEND: [] } : { DTEND: [timeLine('DTEND', end)], DURATION: [] };
}
/** Lays a change over an event, and leaves everything there that it does not speak of. */
function laid(v: Component, d: EventChanges, start: EventTime, now: number): Component {
  const count = Number(lineOf(v, 'SEQUENCE')?.value ?? 0);
  const isMoved = d.start !== undefined || d.end !== undefined;
  return withLines(v, {
    ...(d.title === undefined ? {} : { SUMMARY: [plainLine('SUMMARY', textFor(d.title))] }),
    // The same place and the same text once more, in ways of one program alone. They would go on saying the old one.
    ...(d.location === undefined
      ? {}
      : { ...{ LOCATION: maybe('LOCATION', d.location), GEO: [], 'X-APPLE-STRUCTURED-LOCATION': [] } }),
    ...(d.notes === undefined ? {} : { DESCRIPTION: maybe('DESCRIPTION', d.notes), 'X-ALT-DESC': [] }),
    ...(isMoved && d.start !== undefined && d.end !== undefined
      ? {
          DTSTART: [timeLine('DTSTART', d.start)],
          ...endLines(v, d.start, d.end),
        }
      : {}),
    ...(d.recurrence === undefined
      ? {}
      : { RRULE: d.recurrence === '' ? [] : [ruleFor(d.recurrence, start)] }),
    SEQUENCE: [plainLine('SEQUENCE', String((Number.isFinite(count) ? count : 0) + 1))],
    DTSTAMP: [plainLine('DTSTAMP', stamp(now))],
    'LAST-MODIFIED': [plainLine('LAST-MODIFIED', stamp(now))],
  });
}
/** The file with these events, and with every zone that they name. */
function fileOf(file: Component, events: readonly Component[]): string {
  const others = file.parts.filter((p) => p.name !== 'VEVENT');
  const known = new Set(others.filter((p) => p.name === 'VTIMEZONE').map((p) => lineOf(p, 'TZID')?.value));
  const zones = new Map<string, Component>();
  for (const v of events)
    for (const l of v.lines) {
      const zone = paramOf(l, 'TZID');
      if (zone === undefined || known.has(zone) || zones.has(zone)) continue;
      zones.set(zone, zoneComponent(zone, `${l.value.slice(0, 4)}-01-01`));
    }
  return written({ ...file, parts: [...zones.values(), ...others, ...events] });
}

/** Guests get this file as their invitation, so the program that it has to name is only a calendar (R-547). */
const PRODID = '-//Calendar//EN';

export function newFile(d: EventDraft, uid: string, now: number): string {
  const event: Component = {
    ...{ name: 'VEVENT', parts: [] },
    lines: [plainLine('UID', uid), plainLine('CREATED', stamp(now))],
  };
  const file: Component = {
    ...{ name: 'VCALENDAR', parts: [] },
    lines: [
      ...[plainLine('VERSION', '2.0'), plainLine('PRODID', PRODID)],
      plainLine('CALSCALE', 'GREGORIAN'),
    ],
  };
  const made = laid(event, d, d.start, now);
  return fileOf(file, [withLines(made, { SEQUENCE: [plainLine('SEQUENCE', '0')] })]);
}

const eventsOf = (e: Entry): Component[] => [...(e.master === null ? [] : [e.master]), ...e.changed.values()];

/** The event or the whole series with a change. What was moved or taken out of it stays so, on its new days. */
export function wholeChanged(e: Entry, d: EventChanges, now: number): string {
  const { master } = e;
  const start = master === null ? null : timeIn(master, 'DTSTART', e);
  if (master === null || start === null) throw unreadable();
  const next = d.start ?? start;
  let made = laid(master, d, next, now);
  if (!repeats(e)) return fileOf(e.file, [made]);
  if (d.recurrence === '') return fileOf(e.file, [withLines(made, { RDATE: [], EXDATE: [], EXRULE: [] })]);
  const isAtOnce = JSON.stringify(next) === JSON.stringify(start);
  if (isAtOnce && d.recurrence === undefined) return fileOf(e.file, [made, ...e.changed.values()]);

  const [out, also] = [timesIn(master, 'EXDATE', e), timesIn(master, 'RDATE', e)];
  if (next.kind !== start.kind && out.length + also.length + e.changed.size > 0)
    throw new XinuError(
      'conflict',
      'single ones of this series were changed, so it cannot become one of whole days, or of hours, from here',
    );
  // One that was added at an hour of its own has no place in the series that anybody could move.
  if (!isAtOnce && also.some((t) => t.kind !== start.kind || !isSameTime(t, onDayOf(t, start, start))))
    throw new XinuError(
      'conflict',
      'this series has days of its own at other hours, so its time is changed in the calendar app',
    );
  const moved = (t: EventTime): EventTime => (isAtOnce ? t : shifted(t, start, next));
  const stands = [...e.changed.values()].map((v) => {
    const was = timeIn(v, 'RECURRENCE-ID', e);
    if (was === null) throw unreadable();
    return { v, was };
  });
  if (!isAtOnce) made = withLines(made, { RDATE: also.map((t) => timeLine('RDATE', moved(t))) });
  const left = leftIn(e, made, [...out, ...stands.map((x) => x.was)], moved);
  const kept = out.filter((t) => left.has(keyOf(t)));
  if (!isAtOnce || kept.length < out.length)
    made = withLines(made, { EXDATE: kept.map((t) => timeLine('EXDATE', moved(t))) });
  const changed = stands.flatMap(({ v, was }) => {
    if (!left.has(keyOf(was))) return [];
    if (isAtOnce) return [v];
    const at = timeIn(v, 'DTSTART', e);
    if (at === null) throw unreadable();
    const id = withLines(v, { 'RECURRENCE-ID': [timeLine('RECURRENCE-ID', moved(was))] });
    // One that was not moved itself goes with the series.
    if (keyOf(at) !== keyOf(was)) return id;
    const begins = moved(at);
    const ends = lasting({ start: at, end: endOf(v, at, e), ...lastsOf(v) }, begins);
    return withLines(id, { DTSTART: [timeLine('DTSTART', begins)], ...endLines(id, begins, ends) });
  });
  return fileOf(e.file, [made, ...changed]);
}
/**
 * The keys of those days that were taken out of a series or changed in it, and that it still has once it is another one.
 * One that lies behind its new end goes with all the others there. Any other that it does not have any more has no place
 * that somebody could name, and then nothing is changed.
 */
function leftIn(
  e: Entry,
  made: Component,
  all: readonly EventTime[],
  moved: (t: EventTime) => EventTime,
): Set<string> {
  if (all.length === 0 || e.master === null) return new Set();
  const none = new XinuError(
    'conflict',
    'single days of this series were changed or taken out, and nobody can say which days those are then, so it is changed in the calendar app',
  );
  let before: Set<string>;
  let after: Set<string>;
  let end = Infinity;
  try {
    const next = seriesOf({ ...e, budget: newBudget() }, made);
    before = startsAmong(seriesOf({ ...e, budget: newBudget() }, e.master), all);
    after = startsAmong(next, all.map(moved));
    if (next.rule.count !== undefined || next.rule.until !== undefined)
      end = countOf(next.rule, next.start, next.end, MOST)?.end ?? Infinity;
  } catch (x) {
    if (x instanceof NotSaid || x instanceof TooMuch) throw none;
    throw x;
  }
  const left = new Set<string>();
  for (const t of all) {
    // One that never was in it stands there as it did.
    if (after.has(keyOf(moved(t))) || !before.has(keyOf(t))) left.add(keyOf(t));
    else if (utcOf(moved(t), e.days) < end) throw none;
  }
  return left;
}
/** The day of one of a series, on the clock of that series. */
const dayOfOne = (t: EventTime, series: EventTime): string =>
  t.kind === 'all_day'
    ? t.date
    : series.kind === 'timed'
      ? dayIn(utcOf(t, 'UTC'), series.timeZone)
      : t.at.slice(0, 10);
/** At the hour of `at`, so many days later as this one lies behind the first of its series. */
function onDayOf(t: EventTime, first: EventTime, at: EventTime): EventTime {
  const days = Temporal.PlainDate.from(dayOfOne(first, first)).until(dayOfOne(t, first), {
    largestUnit: 'day',
  }).days;
  const date = dayAfter(at.kind === 'all_day' ? at.date : at.at.slice(0, 10), days);
  return at.kind === 'all_day'
    ? { kind: 'all_day', date }
    : { kind: 'timed', at: `${date}T${at.at.slice(11)}`, timeZone: at.timeZone };
}
/**
 * A time of a series whose first event goes from one time to another. The days are those that each series has on its own
 * clock: the same moment can be another day in another zone, and the rule goes by the day.
 */
const shifted = (t: EventTime, from: EventTime, to: EventTime): EventTime => onDayOf(t, from, to);

/** One of a series with a change, as an event beside the series. `one`: as it is now. */
export function oneChanged(e: Entry, key: string, one: FoundEvent, d: EventChanges, now: number): string {
  const there = e.changed.get(key);
  const { master } = e;
  if (there === undefined && master === null) throw unreadable();
  const plain = there ?? withLines(master ?? e.file, { RRULE: [], RDATE: [], EXDATE: [], EXRULE: [] });
  const start = master === null ? one.start : (timeIn(master, 'DTSTART', e) ?? one.start);
  const begun =
    there ??
    withLines(plain, {
      ...{ 'RECURRENCE-ID': [timeLine('RECURRENCE-ID', timeOfKey(key, start))], DURATION: [] },
      ...{ DTSTART: [timeLine('DTSTART', one.start)], DTEND: [timeLine('DTEND', one.end)] },
    });
  const made = laid(begun, d, one.start, now);
  const others = [...e.changed].filter(([k]) => k !== key).map(([, v]) => v);
  return fileOf(e.file, [...(master === null ? [] : [master]), ...others, made]);
}
/** When one of a series would have been, on the clock of the series. */
const timeOfKey = (key: string, like: EventTime): EventTime =>
  like.kind === 'all_day' ? { kind: 'all_day', date: key } : timedAt(Number(key), like.timeZone);

/** The series without this one. Null: nothing of it is left. */
export function oneTaken(e: Entry, key: string, now: number): string | null {
  const others = [...e.changed].filter(([k]) => k !== key).map(([, v]) => v);
  if (e.master === null) return others.length === 0 ? null : fileOf(e.file, others);
  const start = timeIn(e.master, 'DTSTART', e);
  if (start === null) throw unreadable();
  const out = [...linesOf(e.master, 'EXDATE'), timeLine('EXDATE', timeOfKey(key, start))];
  const made = withLines(laid(e.master, {}, start, now), { EXDATE: out });
  return fileOf(e.file, [made, ...others]);
}
/** The entry with this one in its series again, as the rule makes it. Null: it is in it already. */
export function withOneBack(e: Entry, key: string, now: number): Entry | null {
  const { master } = e;
  const start = master === null ? null : timeIn(master, 'DTSTART', e);
  if (master === null || start === null) throw unreadable();
  const out = timesIn(master, 'EXDATE', e);
  const left = out.filter((t) => keyOf(t) !== key);
  if (left.length === out.length) return null;
  const made = withLines(laid(master, {}, start, now), { EXDATE: left.map((t) => timeLine('EXDATE', t)) });
  return { ...e, master: made };
}
export const fileIn = (e: Entry): string => fileOf(e.file, eventsOf(e));
/** Whether the events of a file name anybody beside the owner: then a server may write to them about any change. */
export const hasOthers = (e: Entry, me: Me): boolean =>
  eventsOf(e).some(
    (v) =>
      linesOf(v, 'ATTENDEE').some((l) => !me.includes(addressOf(l).toLowerCase())) ||
      (lineOf(v, 'ORGANIZER') !== undefined && !me.includes(addressOf(lineOf(v, 'ORGANIZER')).toLowerCase())),
  );
