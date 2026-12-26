import { XinuError } from '../errors.ts';
import rows from '../sources/origins.json' with { type: 'json' };
import type { PageFetcher } from './fetch/pipeline.ts';
import { decoded } from './fetch/decode.ts';
import { charsetOf, kindOf } from './fetch/signals.ts';
import { retryAfter } from './http.ts';

/** What a field of an address may hold. */
export type Field = { optional?: true } & (
  | { type: 'integer'; min: number; max: number }
  | { type: 'number'; min: number; max: number; decimals: number }
  | { type: 'one_of'; values: readonly string[] }
  | { type: 'date'; min: string; max: string }
  /** Words of the owner, such as the name of a town. Whoever asks has taken out of them what may not leave. */
  | { type: 'text'; max: number }
  /** `west,north,east,south`, each with so many places at most. */
  | { type: 'box'; decimals: number }
);
/** A place that code of ours asks by itself. Each row is read by a person before it ships (CHANGES 318). */
export interface ReviewedOrigin {
  name: string;
  origin: string;
  /** With `{field}` where a field stands in the path. Every other field goes into the query. */
  path: string;
  /** What stands in the query of every request. */
  fixed?: Readonly<Record<string, string>>;
  fields: Readonly<Record<string, Field>>;
}
export interface ReviewedSources {
  /** The text that the place answers with. It is a stranger's text like that of any page. */
  ask(row: string, values: Readonly<Record<string, string | number>>, signal: AbortSignal): Promise<string>;
}

const MOST_BYTES = 1_000_000;
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const DATE = /^\d{4}-\d\d-\d\d$/;
const wrong = (why: string): XinuError => new XinuError('policy_blocked', why);

function written(name: string, f: Field, v: string | number): string {
  const refuse = (): never => {
    throw wrong(`the field ${name} does not hold what its row allows`);
  };
  if (f.type === 'one_of') return f.values.includes(String(v)) ? String(v) : refuse();
  if (f.type === 'date')
    return typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) && v >= f.min && v <= f.max
      ? v
      : refuse();
  if (f.type === 'text')
    return typeof v === 'string' && v.length <= f.max && /[\p{L}\p{N}]/u.test(v) && !HIDDEN.test(v)
      ? v
      : refuse();
  if (f.type === 'box') return typeof v === 'string' && isBox(v, f.decimals) ? v : refuse();
  if (typeof v !== 'number' || !Number.isFinite(v) || v < f.min || v > f.max) return refuse();
  if (f.type === 'integer') return Number.isInteger(v) ? String(v) : refuse();
  // More places than allowed would tell more than was reviewed, so they are no rounding error of ours to repair.
  const text = v.toFixed(f.decimals);
  return Number(text) === v ? text : refuse();
}

function isBox(v: string, decimals: number): boolean {
  const parts = v.split(',');
  const isPlain = parts.every((x) => new RegExp(`^-?\\d{1,3}(?:\\.\\d{1,${decimals}})?$`).test(x));
  const [west = NaN, north = NaN, east = NaN, south = NaN] = parts.map(Number);
  const isOnEarth = Math.abs(west) <= 180 && Math.abs(east) <= 180 && north <= 90 && south >= -90;
  return parts.length === 4 && isPlain && isOnEarth && west < east && south < north;
}

/** The address that a row makes of these values, or a refusal: nothing but what stands in the row can be in it. */
export function addressOf(row: ReviewedOrigin, values: Readonly<Record<string, string | number>>): URL {
  for (const name of Object.keys(values))
    if (!Object.hasOwn(row.fields, name)) throw wrong(`the row ${row.name} has no field ${name}`);
  const query = new URLSearchParams(row.fixed);
  let { path } = row;
  for (const [name, f] of Object.entries(row.fields)) {
    const v = values[name];
    const place = `{${name}}`;
    if (v === undefined) {
      if (f.optional === true && !path.includes(place)) continue;
      throw wrong(`the row ${row.name} needs the field ${name}`);
    }
    const text = written(name, f, v);
    if (path.includes(place)) path = path.replace(place, () => encodeURIComponent(text));
    else query.set(name, text);
  }
  const url = new URL(row.origin);
  url.pathname = path;
  url.search = query.toString();
  return url;
}

/** Looks at the rows once at the start: a row that is no fixed place on the web stops it. */
export function checkRows(all: readonly ReviewedOrigin[]): Map<string, ReviewedOrigin> {
  const byName = new Map<string, ReviewedOrigin>();
  for (const row of all) {
    const u = URL.parse(row.origin);
    const places = [...row.path.matchAll(/\{([^}]*)\}/g)].map(([, name = '']) => name);
    const isRight =
      /^[a-z][a-z0-9_]{0,31}$/.test(row.name) &&
      !byName.has(row.name) &&
      u?.protocol === 'https:' &&
      u.origin === row.origin &&
      /^\/[\w\-./{},]*$/.test(row.path) &&
      !row.path.includes('..') &&
      places.every((p) => Object.hasOwn(row.fields, p)) &&
      Object.keys(row.fixed ?? {}).every((name) => !Object.hasOwn(row.fields, name));
    if (!isRight) throw new XinuError('invalid_argument', `the reviewed origin ${row.name} is not in order`);
    byName.set(row.name, row);
  }
  return byName;
}

/** Asks the places of `origins.json`, by the guarded way and with every limit of a page. */
export function reviewedSources(
  pages: Pick<PageFetcher, 'follow'>,
  now: () => number,
  all = rows as readonly ReviewedOrigin[],
): ReviewedSources {
  const byName = checkRows(all);
  return {
    async ask(name, values, signal) {
      const row = byName.get(name);
      if (row === undefined) throw new XinuError('not_found', `there is no reviewed origin ${name}`);
      const { got } = await pages.follow(addressOf(row, values), {
        ...{ signal, source: row.name, accept: 'application/json, text/plain;q=0.5', maxBytes: MOST_BYTES },
        within: (next) => next.origin === row.origin,
      });
      if (got.status !== 200) {
        const wait = retryAfter(got.headers, now());
        throw new XinuError('tool_failed', `${name} answered with ${got.status}`, {
          status: got.status,
          ...(wait === undefined ? {} : { retryAfterMs: wait }),
        });
      }
      const type = got.headers['content-type'];
      if (kindOf(type, got.body) !== 'text')
        throw new XinuError('unsupported', `${name} did not answer with text`);
      return decoded(got.body, charsetOf(type));
    },
  };
}
