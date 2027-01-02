import { instancesOf, parseRule } from '../calendar/recurrence.ts';
import { type EventTime, type TimeRange, timedAt, utcOf, zoneNamed } from '../calendar/time.ts';
import { type Component, lineOf, linesOf, plainLine } from './lines.ts';

const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
/** Years that are looked at to see whether the clocks change by a rule. */
const YEARS = 5;
/** Written one by one where they do not. */
const MOST_CHANGES = 20;
const MINUTE = 60_000;

const compact = (d: Temporal.PlainDateTime): string =>
  d.toString({ smallestUnit: 'second' }).replaceAll(/[-:]/g, '');
const offsetText = (minutes: number): string => {
  const two = (n: number): string => String(n).padStart(2, '0');
  const all = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${two(Math.floor(all / 60))}${two(all % 60)}`;
};
const minutesOf = (z: Temporal.ZonedDateTime): number => Math.round(z.offsetNanoseconds / 60e9);

interface Change {
  /** On the clock as it was until then. */
  wall: Temporal.PlainDateTime;
  from: number;
  to: number;
}
function changesFrom(year: number, zone: string, years: number, most: number): Change[] {
  const out: Change[] = [];
  let at = Temporal.PlainDate.from({ year, month: 1, day: 1 }).toZonedDateTime(zone);
  while (out.length < most) {
    const next = at.getTimeZoneTransition('next');
    if (next === null || next.year >= year + years) break;
    const before = next.subtract({ milliseconds: 1 });
    const [from, to] = [minutesOf(before), minutesOf(next)];
    // Some changes are of the name alone.
    if (from !== to) out.push({ wall: next.toPlainDateTime().add({ minutes: from - to }), from, to });
    at = next;
  }
  return out;
}
/** "The last Sunday in March", when that is what all of these are. */
function ruleOf(all: readonly Change[]): string | null {
  const [first] = all;
  if (first === undefined || all.length < YEARS) return null;
  const { month, dayOfWeek } = first.wall;
  const time = first.wall.toPlainTime();
  const isAlike = all.every(
    ({ wall, from }) =>
      wall.month === month &&
      wall.dayOfWeek === dayOfWeek &&
      from === first.from &&
      wall.toPlainTime().equals(time),
  );
  if (!isAlike) return null;
  const nth = Math.ceil(first.wall.day / 7);
  const isLast = all.every(({ wall }) => wall.day + 7 > wall.daysInMonth);
  if (!isLast && !all.every(({ wall }) => Math.ceil(wall.day / 7) === nth)) return null;
  return `FREQ=YEARLY;BYMONTH=${month};BYDAY=${isLast ? -1 : nth}${DAYS[dayOfWeek - 1] ?? 'SU'}`;
}

/** The zone as iCalendar wants it beside every time that names it. `day`: from this year on. */
export function zoneComponent(zone: string, day: string): Component {
  const year = Number(day.slice(0, 4)) - 1;
  const usual = minutesOf(Temporal.PlainDate.from({ year, month: 1, day: 1 }).toZonedDateTime(zone));
  const part = (c: Change, isSummer: boolean, rule: string | null): Component => ({
    ...{ name: isSummer ? 'DAYLIGHT' : 'STANDARD', parts: [] },
    lines: [
      plainLine('DTSTART', compact(c.wall)),
      plainLine('TZOFFSETFROM', offsetText(c.from)),
      plainLine('TZOFFSETTO', offsetText(c.to)),
      ...(rule === null ? [] : [plainLine('RRULE', rule)]),
    ],
  });
  const near = changesFrom(year, zone, YEARS, YEARS * 6);
  const groups = [near.filter((c) => c.to > c.from), near.filter((c) => c.to < c.from)];
  const rules = groups.map(ruleOf);
  const parts =
    near.length === 0
      ? [
          part(
            { wall: Temporal.PlainDateTime.from(`${year}-01-01T00:00`), from: usual, to: usual },
            false,
            null,
          ),
        ]
      : rules.every((r) => r !== null)
        ? groups.flatMap((g, i) => g.slice(0, 1).map((c) => part(c, c.to > c.from, rules[i] ?? null)))
        : [
            part(
              { wall: Temporal.PlainDateTime.from(`${year}-01-01T00:00`), from: usual, to: usual },
              false,
              null,
            ),
            ...changesFrom(year, zone, MOST_CHANGES, MOST_CHANGES).map((c) => part(c, c.to > c.from, null)),
          ];
  return { name: 'VTIMEZONE', lines: [plainLine('TZID', zone)], parts };
}

const offsetIn = (text: string | undefined): number | null => {
  const [, sign, h, m] = /^([+-])(\d{2})(\d{2})/.exec((text ?? '').trim()) ?? [];
  return sign === undefined ? null : (sign === '-' ? -1 : 1) * (Number(h) * 60 + Number(m));
};
/** From this moment on the clocks are so many minutes ahead of UTC. */
interface Turn {
  at: number;
  to: number;
}
/** For so long two zones have to agree before one is taken for the other: longer than anybody plans. */
const ALIKE_YEARS = 30;
/** A zone that somebody wrote with more parts than any clock has is not worked out. */
const MOST_PARTS = 400;

/** What the clocks of a zone do that a program has made up, within these times. Null: it cannot be said for certain. */
function turnsOf(made: Component, range: TimeRange): { before: number; turns: Turn[] } | null {
  const all: (Turn & { from: number })[] = [];
  if (made.parts.length === 0 || made.parts.length > MOST_PARTS) return null;
  for (const part of made.parts) {
    const [from, to] = [
      offsetIn(lineOf(part, 'TZOFFSETFROM')?.value),
      offsetIn(lineOf(part, 'TZOFFSETTO')?.value),
    ];
    const begins = wallIn(lineOf(part, 'DTSTART')?.value);
    if (from === null || to === null || begins === null) return null;
    // Each stands on the clock as it was until then.
    const turn = (wall: number): Turn & { from: number } => ({ at: wall - from * MINUTE, from, to });
    all.push(turn(begins));
    for (const day of linesOf(part, 'RDATE').flatMap((l) => l.value.split(','))) {
      const wall = wallIn(day);
      if (wall === null) return null;
      all.push(turn(wall));
    }
    const rules = linesOf(part, 'RRULE');
    if (rules.length === 0) continue;
    if (rules.length > 1) return null;
    try {
      const { until, ...rule } = parseRule(rules[0]?.value ?? '');
      if (rule.every !== 'YEARLY') return null;
      const last = until === undefined ? Infinity : wallIn(until.length === 8 ? `${until}T235959` : until);
      if (last === null) return null;
      const start: EventTime = timedAt(begins, 'UTC');
      const series = { start, end: start, rule, except: new Set<string>(), also: [] };
      for (const one of instancesOf(series, { start: begins, end: range.end }, 'UTC')) {
        const next = turn(utcOf(one.start, 'UTC'));
        // The end of a rule is told in UTC.
        if (next.at <= last) all.push(next);
      }
    } catch {
      return null;
    }
  }
  all.sort((a, b) => a.at - b.at);
  const first = all.findLast((t) => t.at <= range.start);
  let now = first?.to ?? all[0]?.from ?? 0;
  const before = now;
  const turns = all.filter((t) => {
    if (t.at <= range.start || t.at >= range.end || t.to === now) return false;
    now = t.to;
    return true;
  });
  return { before, turns };
}
/** `20270328T020000` as if it were UTC. */
function wallIn(text: string | undefined): number | null {
  const [, y, m, d, hh, mm, ss] =
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec((text ?? '').trim()) ?? [];
  const at = Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`);
  return Number.isNaN(at) ? null : at;
}
const minutesAt = (at: number, zone: string): number =>
  minutesOf(Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone));
/** Whether the clocks of this zone do the same at the same moments, and nothing else. */
function doesSo(
  zone: string,
  range: TimeRange,
  { before, turns }: { before: number; turns: Turn[] },
): boolean {
  if (minutesAt(range.start, zone) !== before) return false;
  let at = Temporal.Instant.fromEpochMilliseconds(range.start).toZonedDateTimeISO(zone);
  let offset = before;
  let n = 0;
  for (;;) {
    const next = at.getTimeZoneTransition('next');
    if (next === null || next.epochMilliseconds >= range.end) return n === turns.length;
    at = next;
    const to = minutesOf(next);
    if (to === offset) continue;
    offset = to;
    const turn = turns[n++];
    if (turn === undefined || turn.at !== next.epochMilliseconds || turn.to !== to) return false;
  }
}
/**
 * A zone that a program has made up, by what its clocks do: the owner's own if it does the same, else any that does. One
 * that changes on other days than every zone that is known is none of them, and then no time is made up for it.
 */
function zoneLike(made: Component, owners: string, { from, to }: Years): string | null {
  const range = { start: Date.UTC(from, 0, 1), end: Date.UTC(Math.max(to, from + ALIKE_YEARS), 0, 1) };
  const said = turnsOf(made, range);
  if (said === null) return null;
  if (doesSo(owners, range, said)) return owners;
  return Intl.supportedValuesOf('timeZone').find((zone) => doesSo(zone, range, said)) ?? null;
}

/** The years that somebody asks about, the last one not included. Nothing is promised of any other. */
export interface Years {
  from: number;
  to: number;
}
/**
 * Whether a zone that is written out in a file is the one that it is said to be, in these years: a program may call one of
 * its own after a place, and change the clocks on another day than they do there. Where the file writes nothing of what its
 * clocks do, nobody can say.
 */
function isAsNamed(made: Component | undefined, zone: string, { from, to }: Years): boolean {
  if (made === undefined) return false;
  const range = { start: Date.UTC(from, 0, 1), end: Date.UTC(to, 0, 1) };
  const said = turnsOf(made, range);
  return said !== null && doesSo(zone, range, said);
}

/** The zone that a file calls by this name. Null: nobody can say which it is, and no time is made up for it. */
export function zoneIn(name: string, file: Component, owners: string, years: Years): string | null {
  // A name that everybody knows is that zone, whatever the file writes beside it: many carry an old copy of its rules, and
  // every calendar goes by the name (RFC 7809).
  const plain = zoneNamed(name);
  if (plain !== null) return plain;
  const made = file.parts.find((p) => p.name === 'VTIMEZONE' && lineOf(p, 'TZID')?.value === name);
  // Every event of a calendar brings the same one, and to compare it with all zones takes a while.
  const key = JSON.stringify([name, owners, years, made]);
  const known = found.get(key);
  if (known !== undefined) return known;
  const zone = borrowed(name, made).find((z) => isAsNamed(made, z, years));
  const like = zone ?? (made === undefined ? null : zoneLike(made, owners, years));
  if (found.size >= MOST_FOUND) found.clear();
  found.set(key, like);
  return like;
}
/** Which zones it is said to be: some write their own address in front of the name, and some the name beside it. */
function borrowed(name: string, made: Component | undefined): string[] {
  const last = /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.exec(name)?.[1];
  const inside = last === undefined ? [] : [last, last.split('/').slice(1).join('/')];
  const beside = made === undefined ? undefined : linesOf(made, 'X-LIC-LOCATION')[0]?.value.trim();
  return [...inside, ...(beside === undefined ? [] : [beside])].flatMap((x) => zoneNamed(x) ?? []);
}
const MOST_FOUND = 200;
const found = new Map<string, string | null>();
