import type { TripGap } from '@xinu/proto';
import { sharesPlace } from './places.ts';
import {
  type Segment,
  type When,
  beginOf,
  dayOfWhen,
  daysBetween,
  hourOfWhen,
  isMove,
  maybeSameTrip,
} from './segments.ts';
import { momentOf } from './values.ts';

// What does not fit together in a journey, found by code (rules 26 and 27). Every time is read on the clock of its own place.

/** Whoever arrives before this hour has still to sleep, and whoever travels until later has slept on the way. */
const MORNING = '05:00';
const HOUR_MS = 60 * 60_000;
/** A flight that lands so long before the pick-up is another day of the journey. */
export const SAME_ARRIVAL_MS = 24 * HOUR_MS;
const MOST_NIGHTS = 370;

export interface Gap extends TripGap {
  /** The desk of this car is closed, or waits in vain, when the owner lands: somebody has to write to them. */
  desk?: { car: string; flight: string; lands: string };
  /** The parts of the other journey that this speaks of. */
  beside?: string[];
}

const plus = (day: string, days: number): string => Temporal.PlainDate.from(day).add({ days }).toString();
const DAYS = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** `7 May`. */
export const dayWords = (day: string): string => DAYS.format(Date.parse(`${day}T00:00:00Z`));

interface Span {
  s: Segment;
  from: number;
  to: number;
}
const spansOf = (all: readonly Segment[]): Span[] =>
  all.flatMap((s) =>
    s.start === null || s.end === null ? [] : [{ s, from: momentOf(s.start), to: momentOf(s.end) }],
  );
const nameOf = (s: Segment): string =>
  [s.provider, isMove(s) ? s.service : ''].filter((x) => x !== '').join(' ');

/** A night: the date on which it begins where the owner is, and the moment of the midnight in it. */
interface Night {
  day: string;
  at: number;
}
/** Where a stay on the ground begins or ends. */
interface End {
  when: When;
  s: Segment;
}
const inZone = (day: string, time: string, timeZone: string): number =>
  momentOf({ local: `${day}T${time}`, timeZone });

/**
 * The nights from the arrival to the last day. Each stay on the ground, between two journeys, is counted on its own clock:
 * whoever flies over the date line can have one date twice, and these are two nights.
 */
function nights(all: readonly Segment[]): Night[] {
  const ends = all.flatMap((s) => {
    const [arrives, leaves] = isMove(s) ? [s.end, s.start] : [s.start, s.end];
    return [
      ...(arrives === null
        ? []
        : [{ when: arrives, at: isMove(s) ? momentOf(arrives) : beginOf(s), isFirst: true, s }]),
      ...(leaves === null ? [] : [{ when: leaves, at: momentOf(leaves), isFirst: false, s }]),
    ];
  });
  const first = ends.filter((x) => x.isFirst).sort((a, b) => a.at - b.at)[0];
  const last = ends.filter((x) => !x.isFirst).sort((a, b) => b.at - a.at)[0];
  if (first === undefined || last === undefined || last.at <= first.at) return [];
  const isEarly = (x: End): boolean => isMove(x.s) && hourOfWhen(x.when) < MORNING;

  const found: Night[] = [];
  const stays = (from: End, to: When, isSpared: boolean): void => {
    const { timeZone } = from.when;
    const begin = plus(dayOfWhen(from.when), isEarly(from) ? -1 : 0);
    const count = daysBetween(begin, dayOfLeaving(to, timeZone)) - (isSpared ? 1 : 0);
    for (let i = 0; i < count && found.length < MOST_NIGHTS; i++) {
      const day = plus(begin, i);
      const at = inZone(plus(day, 1), '00:00', timeZone);
      // A short flight around midnight stands between two places and in one night.
      if (at - (found.at(-1)?.at ?? -Infinity) > 12 * HOUR_MS) found.push({ day, at });
    }
  };
  let [here, since]: [End, number] = [first, first.at];
  const moves = spansOf(all)
    .filter(({ s, from, to }) => isMove(s) && to > first.at && from < last.at)
    .sort((a, b) => a.from - b.from);
  for (const { s, from, to } of moves) {
    if (s.start === null || s.end === null || to <= since) continue;
    if (from > since) stays(here, s.start, false);
    [here, since] = [{ when: s.end, s }, to];
  }
  if (last.at > since) stays(here, last.when, isEarly(last));
  return found;
}
/** Whether there is a bed for this night. A seat needs none: the night is not one of those on the ground. */
const hasBed = (night: Night, all: readonly Segment[]): boolean =>
  all.some(({ kind, start, end }) => {
    if (kind !== 'hotel' || start === null) return false;
    const from = dayOfWhen(start);
    // A stay that does not say when it ends covers its first night alone.
    const [out, zone] = end === null ? [plus(from, 1), start.timeZone] : [dayOfWhen(end), end.timeZone];
    return inZone(from, '12:00', start.timeZone) <= night.at && night.at < inZone(out, '12:00', zone);
  });
function bedless(all: readonly Segment[]): Gap[] {
  const free = nights(all).filter((n) => !hasBed(n, all));
  const runs: Night[][] = [];
  for (const n of free) {
    const run = runs.at(-1);
    if (run !== undefined && n.at - (run.at(-1)?.at ?? 0) <= 36 * HOUR_MS) run.push(n);
    else runs.push([n]);
  }
  return runs.map((run) => {
    const [from = '', to = from] = [run[0]?.day, run.at(-1)?.day];
    return run.length === 1
      ? {
          date: dayWords(from),
          problem: `No place to sleep in the night from ${dayWords(from)} to ${dayWords(plus(from, 1))}.`,
        }
      : {
          date: `${dayWords(from)} to ${dayWords(to)}`,
          problem: `No place to sleep for ${run.length} nights, from ${dayWords(from)} to ${dayWords(plus(to, 1))}.`,
        };
  });
}

/** When a desk closes at the latest, in minutes from the start of the day on which it opened. Null: nobody can say. */
export function closingOf(hours: string): number | null {
  const time = String.raw`(\d{1,2})(?:[:.h](\d{2}))?\s?([ap]\.?m\.?)?(?:\s?uhr|\s?h)?`;
  const range = new RegExp(
    String.raw`(?<![\d:.])${time}\s?(?:-|–|—|to|until|till|bis|a|à|as|às)\s?${time}(?![\d:])`,
    'giu',
  );
  const minutes = (h = '', m = '0', half = ''): number | null => {
    const hour = half === '' ? Number(h) : (Number(h) % 12) + (half.toLowerCase().startsWith('p') ? 12 : 0);
    return hour > 24 || Number(m) > 59 ? null : hour * 60 + Number(m);
  };
  const all = [...hours.matchAll(range)].flatMap(([, h, m, half, h2, m2, half2]) => {
    const [opens, closes] = [minutes(h, m, half ?? half2), minutes(h2, m2, half2)];
    if (opens === null || closes === null) return [];
    return [closes <= opens ? closes + 24 * 60 : closes];
  });
  return all.length === 0 ? null : Math.max(...all);
}
const clock = (minutes: number): string =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** A landing after the desk has closed, or after the car was to be fetched. */
function closedDesks(all: readonly Segment[]): Gap[] {
  return all.flatMap((car): Gap[] => {
    const { start } = car;
    if (car.kind !== 'car' || start === null) return [];
    const pickUp = momentOf(start);
    const flight = all
      .flatMap((s) =>
        s.kind === 'flight' && s.end !== null ? [{ s, end: s.end, lands: momentOf(s.end) }] : [],
      )
      .filter(
        ({ s, lands }) =>
          sharesPlace(s.endPlace, car.startPlace) && Math.abs(lands - pickUp) < SAME_ARRIVAL_MS,
      )
      .sort((a, b) => b.lands - a.lands)[0];
    if (flight === undefined) return [];
    const closing = closingOf(car.hours);
    // Advance the local clock (possibly into tomorrow) before applying the offset at closing.
    const closes =
      closing === null
        ? null
        : Temporal.PlainDate.from(dayOfWhen(start))
            .toPlainDateTime()
            .add({ minutes: closing })
            .toZonedDateTime(start.timeZone).epochMilliseconds;
    const lands = `${nameOf(flight.s)} lands at ${hourOfWhen(flight.end)}`;
    const said =
      closes !== null && closing !== null && flight.lands >= closes
        ? `${lands}, and the desk of ${car.provider} closes at ${clock(closing)}.`
        : flight.lands > pickUp
          ? `${lands}, after the pick-up at ${hourOfWhen(start)}.`
          : null;
    if (said === null) return [];
    const desk = { car: car.id, flight: flight.s.id, lands: new Date(flight.lands).toISOString() };
    return [{ date: dayWords(dayOfWhen(flight.end)), problem: said, desk }];
  });
}

/** The day on which a stay ends, on the clock of another place: over the date line it is another one than there. */
function dayOfLeaving(end: When, timeZone: string): string {
  // Where only the day is known, nobody has to be out before noon.
  const at = momentOf(end) + (hourOfWhen(end) === '00:00' ? 12 * HOUR_MS : 0);
  return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone).toPlainDate().toString();
}

/** Two things at one time: two journeys, two beds in one night, or a car that is still out when the owner flies. */
function overlaps(all: readonly Segment[]): Gap[] {
  const spans = spansOf(all).sort((a, b) => a.from - b.from);
  return spans.flatMap((a, i) =>
    spans.slice(i + 1).flatMap((b): Gap[] => {
      const { start } = b.s;
      if (start === null) return [];
      const date = dayWords(dayOfWhen(start));
      const [x, y] = [nameOf(a.s), nameOf(b.s)];
      if (isMove(a.s) && isMove(b.s))
        return b.from < a.to ? [{ date, problem: `${y} leaves before ${x} has arrived.` }] : [];
      if (a.s.kind === 'hotel' && b.s.kind === 'hotel')
        return a.s.end !== null && daysBetween(dayOfWhen(start), dayOfLeaving(a.s.end, start.timeZone)) >= 1
          ? [{ date, problem: `Two places to sleep in one night: ${x} and ${y}.` }]
          : [];
      const isStillOut = a.s.kind === 'car' && b.s.kind === 'flight' && b.from < a.to;
      return isStillOut && a.s.end !== null && sharesPlace(a.s.endPlace || a.s.startPlace, b.s.startPlace)
        ? [
            {
              date,
              problem: `${y} leaves at ${hourOfWhen(start)}, before the car goes back at ${hourOfWhen(a.s.end)}.`,
            },
          ]
        : [];
    }),
  );
}

const MISSING: Readonly<Record<Segment['kind'], readonly [string, string]>> = {
  flight: ['when it leaves', 'when it lands'],
  car: ['when it is picked up', 'when it goes back'],
  hotel: ['the first night', 'the day of leaving'],
  other: ['when it begins', 'when it ends'],
};
/** What the mail left open, so that nobody takes the card for complete. */
const unsaid = (all: readonly Segment[]): Gap[] =>
  all.flatMap((s) => {
    const [start, end] = MISSING[s.kind];
    const open = [...(s.start === null ? [start] : []), ...(s.end === null ? [end] : [])];
    const known = s.start ?? s.end;
    return open.length === 0
      ? []
      : [
          {
            date: known === null ? 'No day' : dayWords(dayOfWhen(known)),
            problem: `${nameOf(s)}: nobody has said ${open.join(' and ')}, on the clock of that place.`,
          },
        ];
  });

/** Everything that does not fit in the parts of one journey. What was cancelled is no part of it any more. */
export function gapsOf(trip: readonly Segment[]): Gap[] {
  const all = trip.filter((s) => s.status !== 'cancelled');
  return [...bedless(all), ...closedDesks(all), ...overlaps(all), ...unsaid(all)];
}

/** The gaps of one journey as its card tells them, among all that there are. */
export function gapsAmong(trip: readonly Segment[], all: readonly Segment[]): Gap[] {
  const found = maybeSameTrip(trip, all);
  if (found === null) return gapsOf(trip);
  const known = found.s.start ?? found.s.end;
  return [
    ...gapsOf(trip),
    {
      date: known === null ? 'No day' : dayWords(dayOfWhen(known)),
      // Without its name: that one can be deleted, and this card stays.
      problem:
        'There is another trip on these days with the same clock. The names of the towns do not tell whether it is this one.',
      beside: found.other.map((s) => s.id),
    },
  ];
}
