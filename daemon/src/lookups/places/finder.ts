import type { JsonObject } from '@xinu/proto';
import { plain } from '../../connections/identity.ts';
import type { LookupDesk } from '../desk.ts';
import type { Point } from '../weather/forecast.ts';
import { KINDS, type KindName } from './kinds.ts';

/** One place, as the source has it. All of it is text that somebody out there wrote. */
export interface Place extends Point {
  name: string;
  /** The street and the town. */
  address: string;
  /** The town alone. */
  town: string;
  /** `amenity=cafe`. */
  tag: string;
  country: string;
  state?: string;
  /** As they are written there. */
  hours?: string;
  website?: string;
  phone?: string;
  /** Where this place stands at the source. */
  url: string;
}
export interface Found extends Place {
  /** From where it was looked for, as the crow flies. */
  km?: number;
  /** That place is only roughly known, and so is the way from it. */
  isRough?: true;
}
export interface Looked {
  found: Found[];
  /** Around which place was looked, as the source calls it. */
  around?: string;
  /** Nobody knows the place that was to be near. */
  unknownArea?: true;
  readAt: number;
}
export interface Wish {
  name?: string;
  kind?: KindName;
  near?: { text: string } | { point: Point };
}

const DAY = 24 * 60 * 60_000;
/** So far around the place, in kilometres: first close by, then wider when there is too little. */
const AROUND = { kind: [1.5, 6], name: [6, 30] } as const;
const ENOUGH = 3;
const MOST = 40;

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {};
const textIn = (o: Fields, ...keys: string[]): string => {
  const v = keys.map((k) => o[k]).find((x) => typeof x === 'string' && x.trim() !== '');
  return typeof v === 'string' ? plain(v, 200) : '';
};
/** Where the number of a house stands before the name of its street. */
const NUMBER_FIRST = new Set('GB US IE CA AU NZ FR LU IN ZA SG'.split(' '));

function placeOf(x: unknown): Place[] {
  const row = fields(x);
  const [address, extra] = [fields(row['address']), fields(row['extratags'])];
  const [lat, lon] = [Number(row['lat']), Number(row['lon'])];
  const label = textIn(row, 'display_name');
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
  if (label === '') return [];
  const country = textIn(address, 'country_code').toUpperCase();
  const state = textIn(address, 'ISO3166-2-lvl4', 'ISO3166-2-lvl3', 'ISO3166-2-lvl6');
  const house = [textIn(address, 'house_number'), textIn(address, 'road', 'pedestrian', 'square')];
  const street = (NUMBER_FIRST.has(country) ? house : house.reverse()).filter((s) => s !== '').join(' ');
  const town = textIn(address, 'city', 'town', 'village', 'municipality', 'county');
  const [hours, website, phone] = [
    textIn(extra, 'opening_hours'),
    textIn(extra, 'website', 'contact:website', 'url'),
    textIn(extra, 'phone', 'contact:phone'),
  ];
  const type = textIn(row, 'osm_type');
  const id = Number(row['osm_id']);
  return [
    {
      ...{ name: textIn(row, 'name') || (label.split(',')[0] ?? label), lat, lon, town, country },
      address: [street, town].filter((s) => s !== '').join(', '),
      tag: `${textIn(row, 'category')}=${textIn(row, 'type')}`,
      ...(state === '' ? {} : { state }),
      ...(hours === '' ? {} : { hours }),
      // An address without `https` leads nowhere that is read.
      ...(/^https?:\/\/\S+$/i.test(website) ? { website } : {}),
      ...(phone === '' ? {} : { phone }),
      url:
        /^(?:node|way|relation)$/.test(type) && Number.isSafeInteger(id)
          ? `https://www.openstreetmap.org/${type}/${id}`
          : 'https://www.openstreetmap.org/',
    },
  ];
}
export function readPlaces(answer: unknown): Place[] {
  if (!Array.isArray(answer)) throw new TypeError('this is no list of places');
  return answer.flatMap(placeOf);
}

/** So that the owner sees which one of that name is meant. */
const withTown = ({ name, town, country }: Place): string =>
  [name, town === name ? '' : town || country].filter((s) => s !== '').join(', ');

const EARTH_KM = 6371;
const rad = (d: number): number => (d * Math.PI) / 180;
export function kmBetween(a: Point, b: Point): number {
  const [dLat, dLon] = [rad(b.lat - a.lat), rad(b.lon - a.lon)];
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The area around a place. Its middle is rounded to about a kilometre, so nobody learns where the owner stands. */
export function boxAround({ lat, lon }: Point, km: number): string {
  const hundredth = (n: number): number => Number(n.toFixed(2)) + 0;
  const [y, x] = [hundredth(lat), hundredth(lon)];
  const high = km / 111;
  const wide = high / Math.max(0.05, Math.cos(rad(y)));
  // A box over the date line would have its west in the east. It ends there.
  return [Math.max(-180, x - wide), Math.min(90, y + high), Math.min(180, x + wide), Math.max(-90, y - high)]
    .map((n) => String(hundredth(n)))
    .join(',');
}

export class PlaceFinder {
  readonly #desk: LookupDesk;

  constructor(desk: LookupDesk) {
    this.#desk = desk;
  }

  async find(w: Wish, asked: { space: string; signal: AbortSignal }): Promise<Looked> {
    // A point comes from the phone of the owner alone.
    const o = { ...asked, isKept: w.near === undefined || !('point' in w.near) };
    const area = w.near === undefined ? null : await this.#areaOf(w.near, o);
    if (area === undefined) return { found: [], unknownArea: true, readAt: 0 };
    // The name says more than the kind, which some places do not have at the source.
    const q = w.name ?? (w.kind === undefined ? '' : `[${KINDS[w.kind].tag}]`);
    if (area === null) {
      const { value, readAt } = await this.#ask({ q, limit: 5 }, o);
      return { found: value, readAt };
    }
    let best: Looked = { found: [], readAt: 0 };
    const around = w.name === undefined ? AROUND.kind : AROUND.name;
    // The place of the owner's phone goes out once, so its one request has the widest area (R-589).
    for (const km of o.isKept ? around : around.slice(-1)) {
      const values = { q, limit: MOST, viewbox: boxAround(area.point, km), bounded: '1' };
      const { value, readAt } = await this.#ask(values, o);
      const found = value
        .map((p) => ({ ...p, km: kmBetween(area.point, p), ...(o.isKept ? {} : { isRough: true as const }) }))
        .toSorted((a, b) => a.km - b.km);
      best = { found, readAt, ...(area.name === undefined ? {} : { around: area.name }) };
      if (found.length >= (w.name === undefined ? ENOUGH : 1)) break;
    }
    return best;
  }

  /** Undefined: there is no such place. */
  async #areaOf(
    near: NonNullable<Wish['near']>,
    o: { space: string; signal: AbortSignal },
  ): Promise<{ point: Point; name?: string } | undefined> {
    if ('point' in near) return { point: near.point };
    const { value } = await this.#ask({ q: near.text, limit: 1 }, o);
    const [first] = value;
    return first === undefined
      ? undefined
      : { point: { lat: first.lat, lon: first.lon }, name: withTown(first) };
  }

  async #ask(
    values: Record<string, string | number>,
    o: { space: string; signal: AbortSignal; isKept?: boolean },
  ): Promise<{ value: Place[]; readAt: number }> {
    const { value, readAt } = await this.#desk.ask({
      ...{ service: 'places', row: 'places', ...o, values, freshMs: DAY, keepMs: 7 * DAY },
      read: (answer) => readPlaces(answer) as unknown as JsonObject[],
    });
    return { value: value as unknown as Place[], readAt };
  }
}
