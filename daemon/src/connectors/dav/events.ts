import { XinuError } from '../../errors.ts';
import {
  type Series,
  countOf,
  instancesOf,
  keyOf,
  lasting,
  parseRule,
  ruleText,
} from '../calendar/recurrence.ts';
import {
  type EventTime,
  type TimeRange,
  dayAfter,
  dayIn,
  instantOf,
  localIn,
  utcOf,
} from '../calendar/time.ts';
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
import { zoneComponent, zoneIn } from './zones.ts';

// One entry of a calendar as a server keeps it: an event, or a series with everything that was changed in it.

/** Who the owner is in this account, in small letters. */
export type Me = readonly string[];
export interface Entry {
  file: Component;
  /** The event, or the one that a series is made of. Null: the owner was invited to single ones of a series. */
  master: Component | null;
  /** Those that were changed, by the key of the one that each stands for. */
  changed: Map<string, Component>;
  owners: string;
}
/** This cannot be said with what is here. The server may be able to. */
export class NotSaid extends Error {}

const unreadable = (): XinuError => new XinuError('provider_error', 'this event cannot be read');

// -- Times

/** `VALUE=DATE` or its form says that it is a day. A time that names no zone is on the clock of whoever looks. */
function timeOf(value: string, line: Line | undefined, file: Component, owners: string): EventTime {
  const [, y, m, d, hh, mm, z] =
    /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(?:\d{2})?(Z)?)?$/.exec(value.trim()) ?? [];
  if (y === undefined || m === undefined || d === undefined) throw unreadable();
  const date = `${y}-${m}-${d}`;
  const time = (() => {
    if (hh === undefined || mm === undefined) return { kind: 'all_day', date } as const;
    const named = paramOf(line, 'TZID');
    const timeZone =
      z !== undefined ? 'UTC' : named === undefined ? owners : zoneIn(named, file, owners, date);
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
const timeIn = (c: Component, name: string, e: Pick<Entry, 'file' | 'owners'>): EventTime | null => {
  const line = lineOf(c, name);
  return line === undefined ? null : timeOf(line.value, line, e.file, e.owners);
};
const timesIn = (c: Component, name: string, e: Pick<Entry, 'file' | 'owners'>): EventTime[] =>
  linesOf(c, name).flatMap((l) => l.value.split(',').map((v) => timeOf(v, l, e.file, e.owners)));

const LONG = /^([+-])?P(?:(\d{1,4})W)?(?:(\d{1,5})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:\d{1,6}S)?)?$/;
function endOf(c: Component, start: EventTime, e: Pick<Entry, 'file' | 'owners'>): EventTime {
  const said = timeIn(c, 'DTEND', e);
  if (start.kind === 'all_day') {
    const [, , weeks = 0, days = 0] = LONG.exec(lineOf(c, 'DURATION')?.value.trim() ?? '') ?? [];
    const long = Number(weeks) * 7 + Number(days);
    const day = said?.kind === 'all_day' ? said.date : dayAfter(start.date, Math.max(1, long));
    // Some programs write the last day of an event in the place of the one after it.
    return { kind: 'all_day', date: day > start.date ? day : dayAfter(start.date) };
  }
  if (said?.kind === 'timed') return utcOf(said, e.owners) < utcOf(start, e.owners) ? start : said;
  const long = lineOf(c, 'DURATION')?.value.trim() ?? '';
  const [, sign, weeks = 0, days = 0, hours = 0, minutes = 0] = LONG.exec(long) ?? [];
  if (long === '' || sign === '-') return start;
  const at = Temporal.PlainDateTime.from(start.at)
    .toZonedDateTime(start.timeZone)
    .add({ days: Number(weeks) * 7 + Number(days) })
    .add({ hours: Number(hours), minutes: Number(minutes) });
  return { ...start, at: at.toPlainDateTime().toString({ smallestUnit: 'minute' }) };
}

// -- Reading

/** The event in a file, with whatever was changed in its series. Null: it holds something else, such as a task. */
export function entryIn(text: string, owners: string): Entry | null {
  const file = componentsIn(text).find((c) => c.name === 'VCALENDAR');
  if (file === undefined) throw unreadable();
  const events = file.parts.filter((p) => p.name === 'VEVENT');
  if (events.length === 0) return null;
  const master = events.find((v) => lineOf(v, 'RECURRENCE-ID') === undefined) ?? null;
  const changed = new Map(
    events.flatMap((v) => {
      const line = lineOf(v, 'RECURRENCE-ID');
      if (line === undefined) return [];
      if (paramOf(line, 'RANGE') !== undefined) throw new NotSaid();
      return [[keyOf(timeOf(line.value, line, file, owners)), v] as const];
    }),
  );
  return { file, master, changed, owners };
}
export const repeats = (e: Entry): boolean =>
  e.master?.lines.some((l) => ['RRULE', 'RDATE', 'EXRULE'].includes(l.name)) === true;

/** The series as arithmetic knows it. */
function seriesOf(e: Entry, master: Component): Series {
  const start = timeIn(master, 'DTSTART', e);
  if (start === null) throw unreadable();
  const rules = linesOf(master, 'RRULE');
  if (rules.length > 1 || lineOf(master, 'EXRULE') !== undefined) throw new NotSaid();
  if (linesOf(master, 'RDATE').some((l) => paramOf(l, 'VALUE') === 'PERIOD')) throw new NotSaid();
  let rule;
  try {
    // Without a rule it comes on its first day, and on those that are named.
    rule = parseRule(rules[0]?.value ?? 'FREQ=DAILY;COUNT=1');
  } catch {
    throw new NotSaid();
  }
  const except = new Set([...timesIn(master, 'EXDATE', e).map(keyOf), ...e.changed.keys()]);
  return { start, end: endOf(master, start, e), rule, except, also: timesIn(master, 'RDATE', e) };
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
  at: { id: string; seriesId: string | null; start: EventTime; end: EventTime; rule?: string },
): FoundEvent {
  const text = (name: string): string => textIn(lineOf(v, name)?.value ?? '').trim();
  const optional = <K extends string>(key: K, value: string): Partial<Record<K, string>> =>
    value === '' ? {} : ({ [key]: value } as Record<K, string>);
  const isMe = (address: string): boolean => n.me.includes(address.toLowerCase());
  const organiser = addressOf(lineOf(v, 'ORGANIZER'));
  const attendees = linesOf(v, 'ATTENDEE').flatMap((l): Attendee[] => {
    const address = addressOf(l);
    if (address === '' || isRoom(l)) return [];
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
  const isMine = lineOf(v, 'ORGANIZER') === undefined || isMe(organiser);
  const status = text('STATUS').toUpperCase();
  const mine = attendees.find((a) => a.isMe);
  return {
    ...{ id: at.id, seriesId: at.seriesId, version: n.version, title: text('SUMMARY') },
    ...{ start: at.start, end: at.end },
    ...{ startUtc: utcOf(at.start, e.owners), endUtc: utcOf(at.end, e.owners) },
    ...{ ...optional('location', text('LOCATION')), ...optional('notes', text('DESCRIPTION')) },
    ...{ ...optional('organiser', organiser), isMine, attendees, attendeesKnown: true, rooms },
    ...(isMine || mine === undefined ? {} : { myResponse: mine.response }),
    ...optional('recurrence', at.rule ?? ''),
    status: status === 'CANCELLED' ? 'cancelled' : status === 'TENTATIVE' ? 'tentative' : 'confirmed',
    isFree: text('TRANSP').toUpperCase() === 'TRANSPARENT',
  };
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
  t.kind === 'timed' && t.timeZone === 'UTC'
    ? { kind: 'timed', at: localIn(instantOf(t.at, 'UTC'), owners), timeZone: owners }
    : t;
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
    return eventOf(e.master, e, n, { id: n.id, seriesId: n.id, start, end, rule: ruleIn(e.master) });
  const [from, to] = shownTimes(start, end, e.owners);
  return eventOf(e.master, e, n, { id: n.id, seriesId: null, start: from, end: to });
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
      : instancesOf(seriesOf(e, master), range, e.owners).map((i) =>
          eventOf(master, e, n, { id: oneId(n.id, i.key), seriesId, start: i.start, end: i.end }),
        );
  return [...plain, ...changedIn(e, n, seriesId)].filter(isIn);
}
function changedIn(e: Entry, n: Named, seriesId: string | null): FoundEvent[] {
  return [...e.changed].map(([key, v]) => {
    const start = timeIn(v, 'DTSTART', e);
    if (start === null) throw unreadable();
    const [from, to] = shownTimes(start, endOf(v, start, e), e.owners);
    return eventOf(v, e, n, { id: oneId(n.id, key), seriesId, start: from, end: to });
  });
}
/** Whether the series is known to be over by then. One without an end never is. */
export function endsBefore(e: Entry, at: number): boolean {
  if (e.master === null || !repeats(e)) return true;
  const s = seriesOf(e, e.master);
  return (
    s.also.every((t) => utcOf(t, e.owners) < at) && (countOf(s.rule, s.start, s.end, MOST)?.end ?? at) < at
  );
}
/** Of one series, to find out when it ends. */
const MOST = 2000;
/** What a server has worked out itself: every one of a series as an event of its own, in UTC. */
export function workedOut(text: string, n: Named, owners: string, isSeries: boolean): FoundEvent[] {
  const e = entryIn(text, owners);
  if (e === null) return [];
  if (repeats(e)) throw new NotSaid();
  const first = e.master === null ? [] : [wholeOf(e, n)].flatMap((x) => x ?? []);
  // The one on the day of the series itself comes without saying which it is.
  const named = first.map((x) => ({
    ...x,
    ...(isSeries ? { id: oneId(n.id, keyOf(x.start)), seriesId: n.id } : {}),
  }));
  return [...named, ...changedIn(e, n, isSeries ? n.id : null)].filter((x) => x.status !== 'cancelled');
}
/** One of a series by its key, wherever it was moved. */
export function oneOf(e: Entry, n: Named, key: string): FoundEvent | null {
  const there = changedIn(e, n, e.master === null ? null : n.id).find((x) => x.id === oneId(n.id, key));
  if (there !== undefined) return there;
  if (e.master === null) return null;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(key)
    ? utcOf({ kind: 'all_day', date: key }, e.owners)
    : Number(key);
  return eventsIn(e, n, { start, end: start + 1 }).find((x) => x.id === oneId(n.id, key)) ?? null;
}

// -- Writing

const stamp = (at: number): string => `${new Date(at).toISOString().slice(0, 19).replaceAll(/[-:]/g, '')}Z`;
const compact = (at: string): string => `${at.replaceAll(/[-:]/g, '')}00`;
function timeLine(name: string, t: EventTime): Line {
  if (t.kind === 'all_day') return plainLine(name, t.date.replaceAll('-', ''), [['VALUE', ['DATE']]]);
  if (t.timeZone === 'UTC') return plainLine(name, `${compact(t.at)}Z`);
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
      ? { DTSTART: [timeLine('DTSTART', d.start)], DTEND: [timeLine('DTEND', d.end)], DURATION: [] }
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

export function newFile(d: EventDraft, uid: string, now: number): string {
  const event: Component = {
    ...{ name: 'VEVENT', parts: [] },
    lines: [plainLine('UID', uid), plainLine('CREATED', stamp(now))],
  };
  const file: Component = {
    ...{ name: 'VCALENDAR', parts: [] },
    lines: [
      ...[plainLine('VERSION', '2.0'), plainLine('PRODID', '-//Xinu Bot//Calendar//EN')],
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
  if (JSON.stringify(next) === JSON.stringify(start)) return fileOf(e.file, [made, ...e.changed.values()]);

  const [out, also] = [timesIn(master, 'EXDATE', e), timesIn(master, 'RDATE', e)];
  if (next.kind !== start.kind && out.length + also.length + e.changed.size > 0)
    throw new XinuError(
      'unsupported',
      'single ones of this series were changed, so it cannot become one of whole days, or of hours, from here',
    );
  const moved = (t: EventTime): EventTime => shifted(t, start, next);
  made = withLines(made, {
    EXDATE: out.map((t) => timeLine('EXDATE', moved(t))),
    RDATE: also.map((t) => timeLine('RDATE', moved(t))),
  });
  const changed = [...e.changed.values()].map((v) => {
    const was = timeIn(v, 'RECURRENCE-ID', e);
    const at = timeIn(v, 'DTSTART', e);
    if (was === null || at === null) throw unreadable();
    const id = withLines(v, { 'RECURRENCE-ID': [timeLine('RECURRENCE-ID', moved(was))] });
    // One that was not moved itself goes with the series.
    if (keyOf(at) !== keyOf(was)) return id;
    const begins = moved(at);
    const ends = lasting({ start: at, end: endOf(v, at, e) }, begins);
    return withLines(id, {
      ...{ DTSTART: [timeLine('DTSTART', begins)], DTEND: [timeLine('DTEND', ends)], DURATION: [] },
    });
  });
  return fileOf(e.file, [made, ...changed]);
}
/** A time of a series whose first event goes from one time to another. */
function shifted(t: EventTime, from: EventTime, to: EventTime): EventTime {
  const day = (x: EventTime): string =>
    x.kind === 'all_day'
      ? x.date
      : from.kind === 'timed'
        ? dayIn(instantOf(x.at, x.timeZone), from.timeZone)
        : x.at.slice(0, 10);
  const { days } = Temporal.PlainDate.from(day(from)).until(day(to), { largestUnit: 'day' });
  const date = dayAfter(day(t), days);
  return to.kind === 'all_day' ? { kind: 'all_day', date } : { ...to, at: `${date}T${to.at.slice(11)}` };
}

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
  like.kind === 'all_day'
    ? { kind: 'all_day', date: key }
    : { ...like, at: localIn(Number(key), like.timeZone) };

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
/** The series with this one in it again. Null: it is in it already. */
export function onePutBack(e: Entry, key: string, now: number): string | null {
  const { master } = e;
  const start = master === null ? null : timeIn(master, 'DTSTART', e);
  if (master === null || start === null) throw unreadable();
  const out = timesIn(master, 'EXDATE', e);
  const left = out.filter((t) => keyOf(t) !== key);
  if (left.length === out.length) return null;
  const made = withLines(laid(master, {}, start, now), { EXDATE: left.map((t) => timeLine('EXDATE', t)) });
  return fileOf(e.file, [made, ...e.changed.values()]);
}
/** Whether the events of a file name anybody beside the owner: then a server may write to them about any change. */
export const hasOthers = (e: Entry, me: Me): boolean =>
  eventsOf(e).some(
    (v) =>
      linesOf(v, 'ATTENDEE').some((l) => !me.includes(addressOf(l).toLowerCase())) ||
      (lineOf(v, 'ORGANIZER') !== undefined && !me.includes(addressOf(lineOf(v, 'ORGANIZER')).toLowerCase())),
  );
