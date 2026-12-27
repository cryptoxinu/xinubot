import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Trigger } from '../automation.ts';

export type Filter = Extract<Trigger, { kind: 'message' }>['filter'];
/** One thing that stands at a place: a line, a part of a page, an entry of a list. */
export interface Item {
  text: string;
  json?: Json;
}

/** The value there, as `/offers/0/price`. Undefined when nothing stands there. */
export function atPointer(v: Json, pointer: string): Json | undefined {
  if (pointer === '') return v;
  if (!pointer.startsWith('/')) return undefined;
  let at: Json | undefined = v;
  for (const part of pointer.slice(1).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(at)) at = /^(?:0|[1-9]\d*)$/.test(key) ? at[Number(key)] : undefined;
    else at = isObject(at) && Object.hasOwn(at, key) ? at[key] : undefined;
    if (at === undefined) return undefined;
  }
  return at;
}
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const itemOf = (json: Json): Item => ({
  text: typeof json === 'string' ? json : canonicalJson(json),
  json,
});
/** What an entry is known by: its own id when it has one, so that a counter in it does not make it a new one. */
export function nameIn({ text, json }: Item): string {
  if (!isObject(json)) return text;
  for (const key of ['id', 'guid', 'url', 'link'])
    if (typeof json[key] === 'string' || typeof json[key] === 'number') return `${key}:${json[key]}`;
  return text;
}

/** A permalink bridges a missing feed ID, but two different IDs may share the same link. */
export function feedNames(item: Item): { save: string[]; match: string[] } {
  const name = nameIn(item);
  const { json } = item;
  if (!isObject(json) || typeof json['url'] !== 'string') return { save: [name], match: [name] };
  const link = `url:${json['url']}`;
  const withId = `linked:${json['url']}`;
  return name === link
    ? { save: [link], match: [link, withId] }
    : { save: [name, withId], match: [name, link] };
}

/** Three digits behind a sign belong to thousands, as in `1,299.00`, `1.299,00` and `1 299`; `0.125` is less than one. */
const NUMBER =
  /((?<![\p{L}\p{N}])[-−])?\p{Sc}?\s?(?:([1-9]\d{0,2}(?:[.,'’\s]\d{3})+)(?!\d)(?:[.,](\d+))?|(\d+)(?:[.,](\d+))?)/u;
/** The first number of a text. Null: there is none. */
export function numberIn(text: string): number | null {
  const [found, minus, groups, parts, whole, rest] = NUMBER.exec(text) ?? [];
  if (found === undefined) return null;
  const n = Number(`${(groups ?? whole ?? '').replaceAll(/\D/g, '')}.${parts ?? rest ?? '0'}`);
  return minus === undefined ? n : -n;
}

/** What a filter asks of: `value` is all of it, and any other name a field of an entry, as `price` or `price.amount`. */
export type FieldOf = (field: string) => Json | undefined;
export const fieldsOf =
  (item: Item, beside: Readonly<Record<string, string>> = {}): FieldOf =>
  (field) => {
    if (field === 'value') return typeof item.json === 'number' ? item.json : item.text;
    const own = item.json === undefined ? undefined : atPointer(item.json, `/${field.split('.').join('/')}`);
    return own ?? beside[field];
  };
/** Whether all of it holds. What is not there, and what is no number where one is asked for, does not. */
export const passes = (filter: Filter, fieldOf: FieldOf): boolean =>
  filter.every(({ field, op, value }) => {
    const found = fieldOf(field);
    if (found === undefined || found === null) return false;
    const text = typeof found === 'string' ? found : canonicalJson(found);
    if (op === 'contains') return plain(text).includes(plain(String(value)));
    if (op === 'equals')
      return plain(text) === plain(String(value)) || (typeof value === 'number' && numberOf(found) === value);
    const [have, want] = [numberOf(found), numberOf(value)];
    if (have === null || want === null) return false;
    return op === 'above' ? have > want : have < want;
  });
export const numberOf = (v: Json): number | null =>
  typeof v === 'number' ? v : typeof v === 'string' ? numberIn(v) : null;
const plain = (s: string): string => s.normalize('NFC').trim().toLowerCase();
