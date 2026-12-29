import type { HouseAbility, HouseKind, Json, JsonObject } from '@xinu/proto';
import { ABILITIES } from '../model.ts';
import { isNearOrigin } from './near.ts';

// What a maker's documented interface is, in a file that is only read (R-468). It holds no code: a request is a method, a
// path and a body with places in it, and an answer is read by pointers and tables. Nothing in it can name another host
// than its own, and what does not fit is refused as a whole.

export type Method = 'GET' | 'POST' | 'PUT';
/** Of an answer: the value at a pointer (RFC 6901) is one of these. */
export interface Test {
  at: string;
  is: (string | number | boolean | null)[];
}
export interface Request {
  method: Method;
  /** With places: `{thing}` for what the maker calls the device, and those of `slots`. */
  path: string;
  body?: JsonObject;
}
/** What stands in one place. `of`: a field of the value asked for. */
export interface Slot {
  of?: string;
  times?: number;
  is?: Record<string, string | number | boolean>;
}
/** One value of an answer, in our form: through a table, or as a whole number after it was multiplied. */
export interface Field {
  at: string;
  times?: number;
  is?: Record<string, Json>;
}
export interface Reading extends Partial<Field> {
  /** For a value of several fields. */
  fields?: Record<string, Field>;
  if?: Test;
  unless?: Test;
}
export type Said = 'confirmed' | 'sent' | 'no_answer' | 'refused';
export interface Doing {
  /** Only a thing for which this holds can do it. */
  has?: Test;
  set?: Request;
  /** Sent along unless a lamp that is off is to stay off. */
  wakes?: JsonObject;
  slots?: Record<string, Slot>;
  /** What the answer says of it. Without this an answer says only that the maker has taken it. */
  answer?: { at: string; is: Record<string, Said> };
  read: Reading;
}
export interface Description {
  v: 1;
  slug: string;
  name: string;
  /** The https address of its maker's host, or for one thing at home `near:` and what it says of itself. */
  origin: string;
  /** Not there for a thing at home that asks for none. */
  key?: {
    label: string;
    page?: string;
    removeBy: string;
    header: string;
    /** Holds `{key}` once. */
    value: string;
  };
  can: { reads: string[]; asks: string[] };
  things: {
    request: Request;
    /** Where the list stands in the answer. Empty: the answer is the list. */
    each: string;
    id: string;
    name: string;
    model?: string;
    room?: string;
    kind: HouseKind;
    /** An entry without one of these is none that this can move. */
    needs?: string[];
    /** Whether the maker reaches the thing now. What it keeps of one that it does not reach is no word of the thing. */
    answers?: Test;
  };
  abilities: Partial<Record<HouseAbility, Doing>>;
  /** Of an interface that no table can hold: a program of the bot in the place of the requests and the pointers (L92h). */
  code?: Code;
}
/** It runs apart, and asks for nothing but these. */
export interface Code {
  /** With a place where something of the thing stands: `/v1/things/{thing}`, also in a query. Only read, with GET. */
  reads: string[];
  /** What sets something. */
  asks: { method: Method; path: string }[];
  sets: HouseAbility[];
  /** What it says of the things beside what it sets. */
  tells?: HouseAbility[];
  /** By path, line by line: so it is shown, signed and kept. */
  files: Record<string, string[]>;
}

export const MOST_REQUESTS = 24;
export const MOST_BODY = 2 * 1024;
export const MOST_ANSWER = 256 * 1024;
const LONGEST = 200;
/**
 * What a description may be of. A way into the house, an alarm and a contact are not among them: nobody could say for how
 * long the word that a maker keeps of one of these holds (R-537, point 9).
 */
export const KINDS: readonly HouseKind[] = [
  ...(['light', 'plug', 'switch', 'blind', 'speaker', 'fan', 'vacuum', 'thermostat', 'sensor'] as const),
];
export const NOT_HERE: ReadonlySet<string> = new Set(['lock', 'camera']);
export const SENSED: readonly string[] = ['temperature', 'humidity', 'light', 'battery'];

const POINTER = /^(?:\/(?:[^~/]|~[01])*)*$/;
const HEADER = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
/** What the way out sets itself, and what would say another host or another length than there is. */
const NO_HEADER = /^(?:host|content-|transfer-|connection$|cookie|accept|user-agent|proxy-|te$|upgrade)/i;
/** Only what an address takes as it stands. */
const PATH = /^\/(?!\/)[A-Za-z0-9._~:@!$&'()*+,;=/{}-]*$/;
const PLACE = /\{([a-z]+)\}/g;

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isPlain = (v: unknown): boolean => ['string', 'number', 'boolean'].includes(typeof v) || v === null;
/** In bytes, as it is sent. */
export const sizeOf = (v: Json): number => Buffer.byteLength(JSON.stringify(v));
/** A plain value as it is written. What is none, or is not there, is written as nothing. */
export const wordOf = (v: Json | undefined): string =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
/** Every place that stands in a text or in a body. */
export function placesIn(v: Json | undefined): string[] {
  if (typeof v === 'string') return [...v.matchAll(PLACE)].map((m) => m[1] ?? '');
  if (Array.isArray(v)) return v.flatMap(placesIn);
  return isObject(v) ? Object.values(v).flatMap(placesIn) : [];
}

/** Reads one object of the file: names what is missing, of another form, or not known. */
export class Reader {
  readonly faults: string[];
  readonly #of: JsonObject;
  readonly #where: string;
  readonly #seen = new Set<string>();

  constructor(v: unknown, where: string, faults: string[]) {
    [this.#where, this.faults] = [where, faults];
    this.#of = isObject(v) ? v : {};
    if (!isObject(v)) this.say('is no object');
  }
  say(what: string, name?: string): void {
    this.faults.push(`${[this.#where, name].filter((x) => x !== undefined && x !== '').join('.')} ${what}`);
  }
  has(name: string): boolean {
    return this.#of[name] !== undefined;
  }
  get(name: string, isGood: (v: unknown) => boolean, form: string, isNeeded = true): Json | undefined {
    this.#seen.add(name);
    const v = this.#of[name];
    if (v === undefined) {
      if (isNeeded) this.say('is missing', name);
    } else if (!isGood(v)) this.say(`is no ${form}`, name);
    return v;
  }
  text(name: string, isNeeded = true): string {
    const isText = (v: unknown): boolean => typeof v === 'string' && v !== '' && v.length <= LONGEST;
    return wordOf(this.get(name, isText, 'text', isNeeded));
  }
  pointer(name: string, isNeeded = true): void {
    this.get(
      name,
      (v) => typeof v === 'string' && v.length <= LONGEST && POINTER.test(v),
      'pointer',
      isNeeded,
    );
  }
  into(name: string, isNeeded = true): Reader | null {
    const v = this.get(name, isObject, 'object', isNeeded);
    return isObject(v)
      ? new Reader(v, `${this.#where === '' ? '' : `${this.#where}.`}${name}`, this.faults)
      : null;
  }
  names = (): string[] => Object.keys(this.#of);
  done(): void {
    for (const name of this.names()) if (!this.#seen.has(name)) this.say('is not known', name);
  }
}

function test(r: Reader | null): void {
  if (r === null) return;
  r.pointer('at');
  r.get('is', (v) => Array.isArray(v) && v.length > 0 && v.every(isPlain), 'list of values');
  r.done();
}
const isFactor = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isTable =
  (isOne: (v: unknown) => boolean) =>
  (v: unknown): boolean =>
    isObject(v) && Object.keys(v).length > 0 && Object.values(v).every(isOne);

function field(r: Reader): void {
  r.pointer('at');
  r.get('times', isFactor, 'factor', false);
  r.get(
    'is',
    isTable((v) => v !== null),
    'table',
    false,
  );
}

/** Its places are all known, and it stays at its own host. */
function request(r: Reader | null, places: readonly string[]): number {
  if (r === null) return 0;
  const method = r.get('method', (v) => ['GET', 'POST', 'PUT'].includes(v as string), 'method that is sent');
  const path = r.text('path');
  if (!PATH.test(path) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) r.say('is no path', 'path');
  const body = r.get('body', isObject, 'object', false);
  if (body !== undefined && method === 'GET') r.say('is of no request that reads', 'body');
  if (sizeOf(body ?? {}) > MOST_BODY) r.say('is larger than 2 KB', 'body');
  for (const p of new Set([...placesIn(path), ...placesIn(body)]))
    if (!places.includes(p)) r.say(`has a place {${p}} that nothing fills`);
  r.done();
  return 1;
}

function doing(r: Reader, ability: string): number {
  test(r.into('has', false));
  const slots = r.into('slots', false);
  for (const name of slots?.names() ?? []) {
    const slot = slots?.into(name) ?? null;
    if (!/^[a-z]+$/.test(name) || name === 'thing' || name === 'key') slot?.say('has a name that is taken');
    slot?.text('of', false);
    slot?.get('times', isFactor, 'factor', false);
    slot?.get(
      'is',
      isTable((v) => isPlain(v) && v !== null),
      'table',
      false,
    );
    slot?.done();
  }
  const places = ['thing', ...(slots?.names() ?? [])];
  const set = r.into('set', false);
  const n = request(set, places);
  if (set !== null && slots === null) r.say('sets nothing of what is asked for');
  const wakes = r.get('wakes', isObject, 'object', false);
  if (placesIn(wakes).length > 0) r.say('has a place in it', 'wakes');
  const answer = r.into('answer', false);
  answer?.pointer('at');
  const words = ['confirmed', 'sent', 'no_answer', 'refused'];
  answer?.get(
    'is',
    isTable((v) => words.includes(v as string)),
    'table of what came of it',
  );
  answer?.done();
  const read = r.into('read');
  test(read?.into('if', false) ?? null);
  test(read?.into('unless', false) ?? null);
  const fields = read?.into('fields', false) ?? null;
  for (const name of fields?.names() ?? []) {
    const one = fields?.into(name) ?? null;
    if (one !== null) field(one);
    one?.done();
    if (ability === 'sensor' && !SENSED.includes(name)) one?.say('is nothing that a maker may be believed');
  }
  if (read !== null && fields === null) field(read);
  if (ability === 'sensor' && fields === null) read?.say('names nothing that is measured');
  read?.done();
  r.done();
  return n;
}

export type Checked = { description: Description } | { faults: string[] };
/** Everything that is wrong with it, or the description. `isCoded`: a program says what stands in no table here. */
export function checkDescription(given: unknown, isCoded = false): Checked {
  const faults: string[] = [];
  const r = new Reader(given, '', faults);
  r.get('v', (v) => v === 1, 'version that is known');
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(r.text('slug'))) r.say('is no plain name', 'slug');
  r.text('name');
  // As it is compared with each address that is asked: small letters, and no port that goes without saying.
  const origin = r.text('origin');
  const isNear = isNearOrigin(origin);
  if (!isNear && (!origin.startsWith('https://') || URL.parse(origin)?.origin !== origin))
    r.say('is no https address of a host alone', 'origin');
  const key = r.into('key', !isNear);
  key?.text('label');
  const page = key?.text('page', false) ?? '';
  if (page !== '' && URL.parse(page)?.protocol !== 'https:') key?.say('is no https address', 'page');
  key?.text('removeBy');
  const header = key?.text('header') ?? '';
  if (!HEADER.test(header) || NO_HEADER.test(header)) key?.say('is no header for a key', 'header');
  const value = key?.text('value') ?? '';
  if (value.split('{key}').length !== 2 || /[\r\n]/.test(value))
    key?.say('does not hold {key} once', 'value');
  key?.done();
  const can = r.into('can');
  const isWords = (v: unknown): boolean =>
    Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '' && x.length <= LONGEST);
  can?.get('reads', isWords, 'list of texts');
  can?.get('asks', isWords, 'list of texts');
  can?.done();

  const things = r.into('things');
  let n = request(things?.into('request') ?? null, []);
  for (const name of ['each', 'id', 'name']) things?.pointer(name);
  for (const name of ['model', 'room']) things?.pointer(name, false);
  const kind = things?.get('kind', (v) => KINDS.includes(v as HouseKind), 'kind that a description can have');
  const isPointers = (v: unknown): boolean =>
    Array.isArray(v) && v.every((x) => typeof x === 'string' && POINTER.test(x));
  things?.get('needs', isPointers, 'list of pointers', false);
  test(things?.into('answers', false) ?? null);
  things?.done();

  const abilities = r.into('abilities');
  for (const name of abilities?.names() ?? []) {
    const one = abilities?.into(name) ?? null;
    if (one === null) continue;
    if (!(ABILITIES as readonly string[]).includes(name) || NOT_HERE.has(name))
      one.say('is nothing that a description can do');
    if (kind === 'sensor' && one.has('set')) one.say('sets something of a sensor');
    n += doing(one, name);
  }
  if (abilities?.names().length === 0 && !isCoded) r.say('is empty', 'abilities');
  if (n > MOST_REQUESTS) r.say(`has more than ${MOST_REQUESTS} requests`, 'abilities');
  r.done();
  return faults.length === 0 ? { description: given as Description } : { faults };
}
