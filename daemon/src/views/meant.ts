import type { Json, JsonObject } from '@xinu/proto';
import { FIELD_ALIASES, LOOK, STILL_TO_COME, VALUE_ALIASES, plainName } from './aliases.ts';
import { type Node, distance, isObject, resolved } from './form.ts';
import { momentOf } from './numbers.ts';
import type { Report } from './report.ts';
import { omit, textOf } from './rows.ts';

/** Which field of the format a name of another kit stands for. */

export type Fields = Record<string, Node>;

/** The fields that hold a time, so that "start" is `at` and never a title. */
const TIMES = new Set(['at', 'until', 'from', 'to', 'day']);
const BY_CODE = /by code\b/;
const EMOJI = /^\p{Extended_Pictographic}/u;
const SPAN = /^(\d{1,2}:\d\d)\s?(?:-|–|to|bis)\s?(\d{1,2}:\d\d)$/;

export const isScalar = (v: Json | undefined): v is string | number | boolean =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const isTime = (v: Json): boolean => typeof v === 'string' && momentOf(v) !== null;

/** The member of an enum that a word stands for. */
export function memberOf(members: readonly string[], v: Json): string | undefined {
  if (typeof v !== 'string') return undefined;
  const word = plainName(v);
  return (
    members.find((m) => m === v || plainName(m) === word) ??
    VALUE_ALIASES[word]?.find((m) => members.includes(m))
  );
}

function fits(field: Node, key: string, v: Json): boolean {
  const n = resolved(field);
  if (n.anyOf !== undefined) return n.anyOf.some((m) => fits(m, key, v));
  if (n.enum !== undefined) return memberOf(n.enum, v) !== undefined;
  if (n.const !== undefined) return false;
  if (key === 'emoji') return typeof v === 'string' && EMOJI.test(v);
  if (n.pattern !== undefined) return typeof v === 'string' && new RegExp(n.pattern).test(v);
  switch (n.type) {
    case 'string':
      if (TIMES.has(key)) return isTime(v) || (typeof v === 'string' && SPAN.test(v));
      return (
        (typeof v === 'string' || typeof v === 'number') && String(v).length <= (n.maxLength ?? Infinity)
      );
    case 'number':
    case 'integer':
      return typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v));
    case 'boolean':
      return typeof v === 'boolean';
    case 'array': {
      const item = resolved(n.items ?? {});
      const list = Array.isArray(v) ? v : undefined;
      if (list === undefined) return false;
      // A layout names its blocks, or has them written inside it.
      if (key === 'blocks') return list.every((x) => typeof x === 'string' || isObject(x));
      if (item.type === 'number') return list.every((x) => x === null || typeof x === 'number');
      if (item.type === 'string') return list.every((x) => typeof x === 'string' || typeof x === 'number');
      return list.every((x) => isObject(x) || typeof x === 'string');
    }
    case 'object':
      return isObject(v);
    case undefined:
    default:
      return false;
  }
}

export const fieldsOf = (n: Node): Fields => n.properties ?? {};

/** The one free field that a name can mean here, or undefined where there is none or more than one. */
export function meant(key: string, v: Json, node: Node, taken: JsonObject): string | undefined {
  const word = plainName(key);
  const free = Object.entries(fieldsOf(node)).filter(
    ([k, f]) => !(k in taken) && k !== 'type' && !BY_CODE.test(f.description ?? '') && fits(f, k, v),
  );
  const has = (k: string): boolean => free.some(([f]) => f === k);
  const same = free.find(([k]) => plainName(k) === word);
  if (same !== undefined) return same[0];
  const known = (FIELD_ALIASES[word] ?? []).filter(has);
  if (known.length === 1) return known[0];
  const [needed, ...more] = known.filter((k) => node.required?.includes(k));
  if (needed !== undefined && more.length === 0) return needed;
  // A word of an enum, or a time, is no title: the closest of these is meant.
  const strict = known.find((k) => TIMES.has(k) || resolved(fieldsOf(node)[k] ?? {}).enum !== undefined);
  if (strict !== undefined && strict === known[0]) return strict;
  if (known.length > 0 || word.length < 4) return undefined;
  const near = free.filter(([k]) => k.length > 3 && distance(word, plainName(k)) === 1);
  return near.length === 1 ? near[0]?.[0] : undefined;
}

/** What a field takes, from the word that stands there. */
function valueFor(field: Node | undefined, v: Json): Json {
  const n = field === undefined ? {} : resolved(field);
  return n.enum === undefined ? v : (memberOf(n.enum, v) ?? v);
}

/** The names of one object after another. */
export class FieldNames {
  readonly #report: Report;
  /** Every word that the view says, in small letters: a colour that one of them names means something. */
  readonly #words: string;

  constructor(report: Report, words: string) {
    this.#report = report;
    this.#words = words;
  }

  /** An object with the names that its type has. */
  of(o: JsonObject, node: Node, path: string, keeps: (key: string) => boolean = () => false): JsonObject {
    const fields = fieldsOf(node);
    const out: JsonObject = {};
    const put = (key: string, v: Json, from: string): void => {
      const now = valueFor(fields[key], v);
      if (key !== from) this.#report.mended(`${path}.${from}`, 'named', key);
      else if (now !== v) this.#report.mended(`${path}.${key}`, 'read_as', now);
      out[key] = now;
    };
    const rest: [string, Json][] = [];
    for (const [key, v] of Object.entries(joinedTimes(o, fields))) {
      if (key in fields && !this.#elsewhere(key, v, node, o)) put(key, v, key);
      else rest.push([key, v]);
    }
    for (const [key, v] of rest) {
      const to = keeps(key) ? undefined : meant(key, v, node, out);
      if (to !== undefined) put(to, v, key);
      else if (key in fields && STILL_TO_COME.has(plainName(textOf(v))) && key === 'state')
        this.#report.mended(`${path}.${key}`, 'read_as', null);
      else if (plainName(key) === 'status' && 'state' in fields && STILL_TO_COME.has(plainName(textOf(v))))
        this.#report.mended(`${path}.${key}`, 'read_as', null);
      else if (!keeps(key) && !(key in fields) && this.#isLook(key, v))
        this.#report.mended(`${path}.${key}`, 'look', null);
      else out[key] = v;
    }
    return out;
  }

  /** A known field with a word that it does not take, and another that does: `state: "coming"` is a tag. */
  #elsewhere(key: string, v: Json, node: Node, o: JsonObject): boolean {
    const field = resolved(fieldsOf(node)[key] ?? {});
    if (key !== 'state' || field.enum === undefined || memberOf(field.enum, v) !== undefined) return false;
    return STILL_TO_COME.has(plainName(textOf(v))) || ('tag' in fieldsOf(node) && !('tag' in o));
  }

  /** Only how it looks, unless the view speaks of it: "What is red is late." */
  #isLook(key: string, v: Json): boolean {
    if (!LOOK.test(key) || /^(html|x|y)$/i.test(key)) return false;
    return typeof v !== 'string' || !/colou?r/i.test(key) || !this.#words.includes(v.toLowerCase());
  }
}

/** A date and a time that stand apart are one moment, and "09:30–10:15" is two. */
function joinedTimes(o: JsonObject, fields: Fields): JsonObject {
  if (!('at' in fields) || 'at' in o) {
    const span = typeof o['at'] === 'string' ? SPAN.exec(o['at']) : null;
    return span === null || 'until' in o || !('until' in fields)
      ? o
      : { ...o, at: span[1] ?? '', until: span[2] ?? '' };
  }
  const time = ['time', 'start', 'starttime', 'start_time', 'startTime', 'hour'].find(
    (k) => typeof o[k] === 'string',
  );
  const date = ['date', 'day', 'due'].find((k) => /^\d{4}-\d\d-\d\d$/.test(textOf(o[k])));
  if (time === undefined) return o;
  const said = textOf(o[time]).trim();
  const [, from = said, to] = SPAN.exec(said) ?? [];
  if (!/^\d{1,2}:\d\d$/.test(from)) return o;
  const end =
    to ??
    ['end', 'endtime', 'end_time', 'endTime'].map((k) => textOf(o[k])).find((v) => /^\d{1,2}:\d\d$/.test(v));
  const day = date === undefined ? '' : `${textOf(o[date])}T`;
  const rest: JsonObject = omit(o, time, ...(date === undefined ? [] : [date]));
  const now: JsonObject = { ...rest, at: `${day}${two(from)}` };
  if (end !== undefined && 'until' in fields && !('until' in o)) {
    for (const k of ['end', 'endtime', 'end_time', 'endTime'])
      if (rest[k] === end) Reflect.deleteProperty(now, k);
    // One that ends at an earlier hour ends in the night after, which is not the day that was named.
    now['until'] = two(end) < two(from) ? two(end) : `${day}${two(end)}`;
  }
  return now;
}
const two = (clock: string): string => clock.padStart(5, '0');
