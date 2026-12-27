import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { TRIPS } from './domains.ts';
import { liveRows } from './rows.ts';
import { countryOf } from './towns.ts';
import { type RowOf, textOf } from './types.ts';
import { checked, folded, momentOf } from './values.ts';

// One flight, stay or car of a journey as its row says it, and which of them belong to one journey (rules 23 and 26).

const DAY_MS = 24 * 60 * 60_000;

export const SEGMENTS = ['flight', 'hotel', 'car', 'other'] as const;
export type SegmentKind = (typeof SEGMENTS)[number];
/** A time as the clock of its place shows it. */
export type When = { local: string; timeZone: string };
export type Status = 'booked' | 'changed' | 'cancelled';
export interface Segment {
  id: string;
  rev: number;
  trip: string;
  kind: SegmentKind;
  provider: string;
  reference: string;
  service: string;
  start: When | null;
  end: When | null;
  startPlace: string;
  endPlace: string;
  hours: string;
  status: Status;
}

/** Older trackers can have a plain date here. Purged history can hold a marker in place of a time. */
export const whenOf = (v: Json | undefined): When | null =>
  v != null && 'value' in checked({ name: 'time', type: 'datetime' }, v) ? (v as When) : null;
const statusOf = (v: Json | undefined): Status => (v === 'cancelled' || v === 'changed' ? v : 'booked');
export function segmentOf({ id, rev, data }: Pick<RowOf, 'id' | 'rev' | 'data'>): Segment {
  const text = (field: string): string => textOf(data[field]);
  return {
    ...{ id, rev, trip: text('trip'), provider: text('provider'), reference: text('reference') },
    ...{ service: text('service'), startPlace: text('start_place'), endPlace: text('end_place') },
    ...{ hours: text('hours'), start: whenOf(data['start']), end: whenOf(data['end']) },
    ...{ kind: SEGMENTS.find((k) => k === data['kind']) ?? 'other', status: statusOf(data['status']) },
  };
}
export const segmentsIn = (r: Reader, space: string): Segment[] =>
  liveRows(r, { space, slug: TRIPS }).map(segmentOf);

export const dayOfWhen = ({ local }: When): string => local.slice(0, 10);
export const hourOfWhen = ({ local }: When): string => local.slice(11);
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
export const isMove = ({ kind }: Pick<Segment, 'kind'>): boolean => kind === 'flight' || kind === 'other';

/** A code without what people put between its signs. */
export const codeOf = (text: string): string => text.replaceAll(/[^\p{L}\p{N}]/gu, '').toUpperCase();

// -- Places

/** They stand beside the name of a town and say nothing of it. */
const NO_TOWN = new Set([
  ...['airport', 'aeroport', 'aeroporto', 'aeropuerto', 'flughafen', 'terminal', 'station', 'bahnhof'],
  ...['hauptbahnhof', 'hbf', 'international', 'intl', 'city', 'centre', 'center', 'downtown', 'central'],
  ...['the', 'at', 'in', 'of', 'desk', 'arrivals', 'departures', 'north', 'south', 'east', 'west', 't'],
]);
const isCountry = (name: string): boolean => countryOf(name) !== null;
interface Part {
  /** As it is written, without its figures. */
  text: string;
  name: string;
}
/** `Lisbon Airport (LIS), Portugal` is `lisbon` and `lis`. The line of a street with its number names no town. */
function partsOf(place: string): Part[] {
  const all = place.split(/[,;()/|\n]|\s[-–—]\s/u).flatMap((part): Part[] => {
    const words = part.split(/\s+/).filter((w) => w !== '');
    if (
      words.length > 1 &&
      words.some((w) => /^\d{1,3}\p{L}?$/u.test(w)) &&
      !words.some((w) => /\d{4}/.test(w))
    )
      return words.every((w) => /\d/.test(w) || NO_TOWN.has(folded(w))) ? [] : streetless(words);
    const own = words.filter((w) => !/\d/.test(w) && !NO_TOWN.has(folded(w)));
    const text = own.join(' ');
    return text === '' ? [] : [{ text, name: folded(text) }];
  });
  // A town that has the name of its country, such as Singapore, is all that there is.
  const towns = all.filter((x) => !isCountry(x.name));
  return towns.length > 0 ? towns : all;
}
/** `Lisbon Terminal 1` is Lisbon, and `Rua Augusta 12` is no town. */
const streetless = (words: readonly string[]): Part[] => {
  const at = words.findIndex((w) => NO_TOWN.has(folded(w)));
  const text = at <= 0 ? '' : words.slice(0, at).join(' ');
  return text === '' ? [] : [{ text, name: folded(text) }];
};
/** `lisbon` and `lisbon portela`: one begins with all the words of the other. `york` and `new york` are two. */
const isSamePart = (a: Part, b: Part): boolean =>
  a.name === b.name || a.name.startsWith(`${b.name} `) || b.name.startsWith(`${a.name} `);
export const sharesPlace = (a: string, b: string): boolean => {
  const of = partsOf(b);
  return partsOf(a).some((x) => of.some((y) => isSamePart(x, y)));
};
/** Keep the words and numbers that distinguish desks, streets and terminals in the same town. */
function locationOf(place: string): { words: string; country: string } {
  const parts = folded(place).split(/\s*,\s*/);
  const last = parts.at(-1) ?? '';
  const country = parts.length > 1 && isCountry(last) ? last : '';
  if (country !== '') parts.pop();
  const words = parts
    .join(' ')
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  return { words, country };
}

/** A shorter mention cannot erase details. Adding them alone does not mean the booking moved. */
export function placeChange(now: string, next: string): 'keep' | 'fill' | 'move' {
  const before = locationOf(now);
  const after = locationOf(next);
  if (after.words === '') return 'keep';
  if (before.words === '') return 'fill';
  if (before.country && after.country && before.country !== after.country) return 'move';
  if (before.words === after.words) return 'keep';
  if (sharesPlace(now, next)) {
    if (` ${before.words} `.includes(` ${after.words} `)) return 'keep';
    if (` ${after.words} `.includes(` ${before.words} `)) return 'fill';
  }
  return 'move';
}
/** What a journey to there is called. */
function townOf(place: string): string | null {
  const all = partsOf(place);
  return (all.findLast((x) => !/^[A-Z]{3}$/.test(x.text)) ?? all.at(-1))?.text ?? null;
}
/** `Lisbon – Porto, 7 May`, for a leg that has no number and shares its code with another one. */
export function legName(
  s: Pick<Segment, 'startPlace' | 'endPlace' | 'start'>,
  isTaken: (name: string) => boolean,
): string | null {
  const [from, to] = [townOf(s.startPlace), townOf(s.endPlace)];
  if (from === null || to === null) return null;
  const route = `${from} – ${to}`;
  const names = [route];
  if (s.start !== null) {
    const day = `${route}, ${DAY_WORDS.format(Date.parse(`${dayOfWhen(s.start)}T00:00:00Z`))}`;
    names.push(day, `${day} ${hourOfWhen(s.start)}`);
  }
  return names.find((name) => !isTaken(name)) ?? null;
}
const DAY_WORDS = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const placesOf = (s: Segment): string[] => [s.startPlace, s.endPlace].filter((x) => x !== '');

// -- Journeys

const isNearInTime = (a: Segment, b: Segment): boolean => {
  const [x, y] = [a, b].map((s) => {
    const all = [s.start, s.end].flatMap((w) => (w === null ? [] : [dayOfWhen(w)])).sort();
    return all.length === 0 ? null : { from: all[0] ?? '', to: all.at(-1) ?? '' };
  });
  if (x === null || y === null || x === undefined || y === undefined) return false;
  return daysBetween(x.to, y.from) <= 1 && daysBetween(y.to, x.from) <= 1;
};
/** What belongs to one journey: one booking, or a place that both have at about the same time. */
const belongs = (a: Segment, b: Segment): boolean =>
  (a.reference !== '' &&
    codeOf(a.reference) === codeOf(b.reference) &&
    folded(a.provider) === folded(b.provider)) ||
  (isNearInTime(a, b) && placesOf(a).some((x) => placesOf(b).some((y) => sharesPlace(x, y))));

/** The journeys that this part could be one of, each once, the earliest first. */
export function tripsFor(s: Segment, all: readonly Segment[]): string[] {
  const found = all.filter(
    (x) => x.id !== s.id && x.trip !== '' && x.status !== 'cancelled' && belongs(s, x),
  );
  return [...new Map(found.map((x) => [folded(x.trip), x.trip])).values()];
}
const MONTHS = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** `Lisbon, May 2027`, and with a number when there is another one of that name. */
export function newTrip(s: Segment, all: readonly Segment[]): string {
  const [place, when] = isMove(s)
    ? [s.endPlace || s.startPlace, s.end ?? s.start]
    : [s.startPlace, s.start ?? s.end];
  const town = townOf(place) ?? s.provider;
  const month = when === null ? '' : `, ${MONTHS.format(Date.parse(`${dayOfWhen(when)}T00:00:00Z`))}`;
  const taken = new Set(all.map((x) => folded(x.trip)));
  const name = `${town}${month}`;
  for (let n = 1; ; n += 1) {
    const own = n === 1 ? name : `${name} (${n})`;
    if (!taken.has(folded(own))) return own;
  }
}
export const ofTrip = (trip: string, all: readonly Segment[]): Segment[] =>
  all
    .filter((x) => folded(x.trip) === folded(trip))
    .sort((a, b) => beginOf(a) - beginOf(b) || (a.id < b.id ? -1 : 1));
/** Where it stands among the others. A stay of which only the day is known comes after what brings the owner there. */
export const beginOf = ({ kind, start, end }: Segment): number => {
  const w = start ?? end;
  if (w === null) return Number.MAX_SAFE_INTEGER;
  return momentOf(
    kind === 'hotel' && w === start && hourOfWhen(w) === '00:00'
      ? { ...w, local: `${dayOfWhen(w)}T23:59` }
      : w,
  );
};

// -- The row that a part of a mail is about

type Told = Pick<
  Segment,
  'kind' | 'provider' | 'reference' | 'service' | 'start' | 'startPlace' | 'endPlace'
>;
export const isSameRoute = (a: Told, b: Told): boolean =>
  a.startPlace !== '' &&
  b.startPlace !== '' &&
  sharesPlace(a.startPlace, b.startPlace) &&
  (a.endPlace === '' || b.endPlace === '' ? a.endPlace === b.endPlace : sharesPlace(a.endPlace, b.endPlace));
/** Where the row says less than the mail, it can still be the one. */
const couldBeRoute = (p: Told, s: Segment): boolean =>
  isSameRoute(p, s) ||
  ((s.startPlace === '' || s.endPlace === '') &&
    (s.startPlace === '' || sharesPlace(p.startPlace, s.startPlace)) &&
    (s.endPlace === '' || sharesPlace(p.endPlace, s.endPlace)));
const only = <T>(all: readonly T[]): T | null => (all.length === 1 ? (all[0] ?? null) : null);
/** Of several the one whose day is nearest, when no other is as near. */
function nearest(p: Told, all: readonly Segment[]): Segment | null {
  if (p.start === null) return only(all);
  const { local } = p.start;
  const exact = only(all.filter((s) => s.start?.local === local));
  if (exact !== null) return exact;
  const day = dayOfWhen(p.start);
  const far = all
    .map((s) => ({ s, days: s.start === null ? 9999 : Math.abs(daysBetween(day, dayOfWhen(s.start))) }))
    .sort((a, b) => a.days - b.days);
  return far[0] !== undefined && far[0].days !== far[1]?.days ? far[0].s : null;
}

/** The row of this booking (rule 23). A flight that got another number is found by its route. `several`: nobody guesses. */
export function rowOfBooking(p: Told, all: readonly Segment[]): Segment | 'several' | null {
  const same = all.filter(
    (s) =>
      s.kind === p.kind &&
      folded(s.provider) === folded(p.provider) &&
      codeOf(s.reference) === codeOf(p.reference),
  );
  if (same.length === 0) return null;
  const numbered = same.filter((s) => codeOf(s.service) === codeOf(p.service));
  // A car has no service number. Its pick-up town can change without changing the booking key.
  if (p.kind === 'car' && numbered.length === 1) return only(numbered);
  if (p.service !== '') {
    if (numbered.length > 0) return nearest(p, numbered) ?? 'several';
    return nearest(
      p,
      same.filter((s) => isSameRoute(p, s)),
    );
  }
  // Two trains under one code can leave the same town: they are told apart by where they go.
  if (isMove(p) && p.startPlace !== '' && p.endPlace !== '') {
    const there = same.filter((s) => couldBeRoute(p, s));
    if (there.length > 0) return nearest(p, there) ?? 'several';
    if (same.every((s) => s.startPlace !== '')) return null;
  }
  const there = same.filter((s) => p.startPlace !== '' && sharesPlace(p.startPlace, s.startPlace));
  if (there.length > 0) return nearest(p, there) ?? 'several';
  // A mail that says "your booking" and no more means the only one that there is.
  return p.startPlace === '' || same.some((s) => s.startPlace === '') ? (only(same) ?? 'several') : null;
}
/** The one that a mail without a code can mean: of this company, with this number, on about this day. */
export const rowWithoutCode = (p: Told, all: readonly Segment[]): Segment | null =>
  only(
    all.filter(
      (s) =>
        s.kind === p.kind &&
        folded(s.provider) === folded(p.provider) &&
        (p.service === '' && isMove(p) && p.startPlace !== '' && p.endPlace !== ''
          ? couldBeRoute(p, s)
          : codeOf(s.service) === codeOf(p.service)) &&
        p.start !== null &&
        s.start !== null &&
        Math.abs(daysBetween(dayOfWhen(p.start), dayOfWhen(s.start))) <= 1,
    ),
  );
