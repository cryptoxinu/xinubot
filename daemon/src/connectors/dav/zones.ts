import { instantOf, zoneNamed } from '../calendar/time.ts';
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
/** A zone that a program has made up, by what its clocks do: the owner's own if it does the same, else any that does. */
function zoneLike(made: Component, owners: string, day: string): string | null {
  const latest = (name: string): Component | undefined =>
    made.parts
      .filter((p) => p.name === name)
      .sort((a, b) =>
        (lineOf(b, 'DTSTART')?.value ?? '').localeCompare(lineOf(a, 'DTSTART')?.value ?? ''),
      )[0];
  const [winter, summer] = [latest('STANDARD'), latest('DAYLIGHT')];
  const usual = offsetIn(lineOf(winter ?? made, 'TZOFFSETTO')?.value);
  if (usual === null) return null;
  const other = summer === undefined ? usual : offsetIn(lineOf(summer, 'TZOFFSETTO')?.value);
  if (other === null) return null;
  const rule = lineOf(summer ?? made, 'RRULE')?.value ?? '';
  const month = Number(
    /BYMONTH=(\d+)/.exec(rule)?.[1] ?? lineOf(summer ?? made, 'DTSTART')?.value.slice(4, 6) ?? 3,
  );
  // South of the equator the summer lies around the first of January.
  const [january, july] = month >= 7 ? [other, usual] : [usual, other];
  const year = day.slice(0, 4);
  const isLike = (zone: string): boolean => {
    const at = (d: string): number =>
      (instantOf(`${year}-${d}T12:00`, 'UTC') - instantOf(`${year}-${d}T12:00`, zone)) / MINUTE;
    return at('01-01') === january && at('07-01') === july;
  };
  if (isLike(owners)) return owners;
  return Intl.supportedValuesOf('timeZone').find(isLike) ?? null;
}

/** The zone that a file calls by this name. Null: nobody can say which it is, and no time is made up for it. */
export function zoneIn(name: string, file: Component, owners: string, day: string): string | null {
  const plain = zoneNamed(name);
  if (plain !== null) return plain;
  // Some write their own address in front of it.
  const last = /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.exec(name)?.[1];
  const inside =
    last === undefined ? null : (zoneNamed(last) ?? zoneNamed(last.split('/').slice(1).join('/')));
  if (inside !== null) return inside;
  const made = file.parts.find((p) => p.name === 'VTIMEZONE' && lineOf(p, 'TZID')?.value === name);
  if (made === undefined) return null;
  const said = linesOf(made, 'X-LIC-LOCATION')[0]?.value.trim();
  const named = said === undefined ? null : zoneNamed(said);
  if (named !== null) return named;
  // Every event of a calendar brings the same one, and to compare it with all zones takes a while.
  const key = JSON.stringify([owners, day.slice(0, 4), made]);
  const known = found.get(key);
  if (known !== undefined) return known;
  const like = zoneLike(made, owners, day);
  if (found.size >= MOST_FOUND) found.clear();
  found.set(key, like);
  return like;
}
const MOST_FOUND = 200;
const found = new Map<string, string | null>();
