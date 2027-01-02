import type { Json, JsonObject } from '@xinu/proto';
import { stringify } from 'yaml';
import { isBotSlug, isSlug } from '../bots/names.ts';
import { XinuError } from '../errors.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import { captureOf, endsOf } from './capture-form.ts';
import { refuse } from './refuse.ts';
import {
  type Collection,
  type Condition,
  FIELD_TYPES,
  type FieldDef,
  NOW,
  OPS,
  type Schema,
  type SortBy,
  type Template,
  type Values,
  type ViewDef,
  textOf,
} from './types.ts';
import { checked, folded } from './values.ts';

export { refuse } from './refuse.ts';
export const MAX_FIELDS = 40;
const MAX_NAMES = 20;
const MAX_OPTIONS = 100;
const MAX_WORDS = 200;
const NAME = /^[a-z][a-z0-9_]{0,39}$/;

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Only these keys, as a word that nobody reads would be lost without a sound. */
function only(at: string, v: JsonObject, keys: readonly string[]): void {
  const odd = Object.keys(v).find((k) => !keys.includes(k));
  if (odd !== undefined) refuse(at, 'holds something that no tracker has');
}
function texts(at: string, v: Json | undefined, o: { most: number; long?: number }): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > o.most) return refuse(at, `is a list of at most ${o.most} texts`);
  const out = v.map((x) =>
    typeof x === 'string' && x.trim() !== '' && x.length <= (o.long ?? 200)
      ? x.trim()
      : refuse(at, 'holds something that is no short text'),
  );
  return new Set(out.map(folded)).size === out.length ? out : refuse(at, 'names one twice');
}
function fieldNames(at: string, v: Json | undefined, fields: readonly FieldDef[]): string[] {
  const names = texts(at, v, { most: MAX_FIELDS });
  if (names.some((n) => !fields.some((f) => f.name === n))) refuse(at, 'names a field that is not there');
  return names;
}

function fieldOf(v: Json | undefined, i: number): FieldDef {
  const at = `fields[${i}]`;
  if (!isObject(v)) return refuse(at, 'is a name with a type');
  only(at, v, ['name', 'type', 'options', 'also']);
  const { name, type } = v;
  if (typeof name !== 'string' || !NAME.test(name))
    return refuse(at, 'needs a name of small letters, digits and _');
  const known = FIELD_TYPES.find((t) => t === type);
  if (known === undefined) return refuse(name, `needs one of the types ${FIELD_TYPES.join(', ')}`);
  const options = texts(name, v['options'], { most: MAX_OPTIONS });
  if ((known === 'select') !== options.length > 0)
    return refuse(name, known === 'select' ? 'needs options' : 'has options and is no select');
  const also = texts(name, v['also'], { most: MAX_NAMES });
  return {
    ...{ name, type: known },
    ...(options.length === 0 ? {} : { options }),
    ...(also.length === 0 ? {} : { also }),
  };
}
export function fieldsOf(v: Json | undefined): FieldDef[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_FIELDS)
    return refuse('fields', `holds 1 to ${MAX_FIELDS} fields`);
  const fields = v.map(fieldOf);
  if (new Set(fields.map((f) => f.name)).size < fields.length) refuse('fields', 'names one twice');
  return fields;
}

/** `now`: a view may hold a time against the moment at which it is looked at. */
export function conditionsOf(
  v: Json | undefined,
  fields: readonly FieldDef[],
  { now = false } = {},
): Condition[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 20) return refuse('where', 'is a list of at most 20 conditions');
  return v.map((c): Condition => {
    if (!isObject(c)) return refuse('where', 'holds {field, op, value}');
    only('where', c, ['field', 'op', 'value']);
    const field = fields.find((f) => f.name === c['field']);
    if (field === undefined) return refuse('where', 'names a field that is not there');
    const op = OPS.find((o) => o === c['op']) ?? refuse('where', `needs one of ${OPS.join(', ')}`);
    const { value } = c;
    if (op === 'empty' || op === 'not_empty') return { field: field.name, op };
    const one = (x: Json | undefined): Json => {
      const got = x === undefined || x === null ? { wrong: 'needs a value' } : checked(field, x);
      return 'wrong' in got ? refuse(field.name, got.wrong) : got.value;
    };
    if (op === 'in')
      return Array.isArray(value) && value.length <= 200
        ? { field: field.name, op, value: value.map(one) }
        : refuse(field.name, 'needs a list of values for in');
    if (op === 'contains')
      return typeof value === 'string' && value.trim() !== '' && TEXTS.has(field.type)
        ? { field: field.name, op, value }
        : refuse(field.name, 'needs a text for contains, and holds texts');
    if (now && field.type === 'datetime' && value === NOW)
      return IN_ORDER.has(op)
        ? { field: field.name, op, value }
        : refuse(field.name, 'is held against now by an order');
    return { field: field.name, op, value: one(value) };
  });
}
const TEXTS = new Set<FieldDef['type']>(['text', 'select', 'url']);
const IN_ORDER = new Set<Condition['op']>(['lt', 'lte', 'gt', 'gte']);

export function sortOf(v: Json | undefined, fields: readonly FieldDef[]): SortBy[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 5) return refuse('sort', 'is a list of at most 5 fields');
  return v.map((s): SortBy => {
    if (!isObject(s) || !fields.some((f) => f.name === s['field']))
      return refuse('sort', 'names a field that is not there');
    only('sort', s, ['field', 'dir']);
    const { field, dir = 'asc' } = s;
    return dir === 'asc' || dir === 'desc'
      ? { field: textOf(field), dir }
      : refuse('sort', 'goes asc or desc');
  });
}
export function viewsOf(v: Json | undefined, fields: readonly FieldDef[]): ViewDef[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_NAMES) return refuse('views', `is a list of at most ${MAX_NAMES}`);
  const views = v.map((x): ViewDef => {
    if (!isObject(x)) return refuse('views', 'holds {name, columns, where, sort}');
    only('views', x, ['name', 'columns', 'where', 'sort']);
    const { name } = x;
    if (typeof name !== 'string' || !NAME.test(name)) return refuse('views', 'needs a name of small letters');
    const columns = fieldNames('views', x['columns'], fields);
    return {
      ...{ name, columns: columns.length === 0 ? fields.map((f) => f.name) : columns },
      ...{ where: conditionsOf(x['where'], fields, { now: true }), sort: sortOf(x['sort'], fields) },
    };
  });
  if (new Set(views.map((x) => x.name)).size < views.length) refuse('views', 'names one twice');
  return views;
}

const KEYS = [
  ...(['fields', 'key', 'protected', 'views', 'writers', 'owner_only', 'private'] as const),
  ...(['booking_domains', 'capture', 'ends'] as const),
] as const;
function schemaOf(top: JsonObject): Schema {
  const fields = fieldsOf(top['fields']);
  const key = fieldNames('key', top['key'], fields);
  if (key.length === 0) refuse('key', 'names at least one field');
  const ownerOnly = fieldNames('owner_only', top['owner_only'], fields);
  if (key.some((k) => ownerOnly.includes(k))) refuse('owner_only', 'names a field of the key');
  const writers = texts('writers', top['writers'], { most: MAX_NAMES, long: 64 });
  if (!writers.every(isBotSlug)) refuse('writers', 'names something that is no bot');
  const isPrivate = top['private'] ?? false;
  if (typeof isPrivate !== 'boolean') return refuse('private', 'is true or false');
  const [capture, ends] = [captureOf(top['capture'], fields), endsOf(top['ends'], fields)];
  return {
    ...{ fields, key, protected: fieldNames('protected', top['protected'], fields) },
    ...{ views: viewsOf(top['views'], fields), writers, owner_only: ownerOnly, private: isPrivate },
    booking_domains: texts('booking_domains', top['booking_domains'], { most: MAX_WORDS, long: 253 }),
    ...(capture.length === 0 ? {} : { capture }),
    ...(ends === null ? {} : { ends }),
  };
}
function topOf(text: string): JsonObject {
  try {
    const top = plainDocument(text).doc.toJS() as Json;
    return isObject(top) ? top : refuse('text', 'holds no fields');
  } catch (e) {
    if (e instanceof NotPlain) return refuse('text', `is no plain YAML: ${e.message}`);
    throw e;
  }
}

/** The file of a tracker. Throws `invalid_argument` with the name of what is wrong. */
export function readSchema(text: string): Schema {
  const top = topOf(text);
  only('text', top, KEYS);
  return schemaOf(top);
}
export function readTemplate(slug: string, text: string): Template {
  const top = topOf(text);
  only('text', top, [...KEYS, 'when', 'about', 'kept_by']);
  if (!isSlug(slug)) refuse('text', 'has a name that is no slug');
  const { about, kept_by: keptBy } = top;
  return {
    ...{ ...schemaOf(top), slug, when: texts('when', top['when'], { most: MAX_WORDS }).map(folded) },
    ...(about === undefined ? {} : { about: textOf(about) }),
    ...(keptBy === undefined ? {} : { keptBy: textOf(keptBy) }),
  };
}
/** What a bot has asked for, read by the same rules as a file. */
export const madeSchema = (top: JsonObject): Schema => {
  only('define', top, KEYS);
  return schemaOf(top);
};

/** The file as it is written: nothing that says nothing. */
export function writeSchema(s: Schema): string {
  const list = <T>(name: string, all: readonly T[]): Record<string, readonly T[]> =>
    all.length === 0 ? {} : { [name]: all };
  return stringify({
    ...{ fields: s.fields, key: s.key },
    ...list('protected', s.protected),
    ...list('views', s.views),
    writers: s.writers,
    ...list('owner_only', s.owner_only),
    ...(s.private ? { private: true } : {}),
    ...list('booking_domains', s.booking_domains),
    ...list('capture', s.capture ?? []),
    ...(s.ends === undefined ? {} : { ends: s.ends }),
  });
}

export const fieldIn = (c: Collection, name: string): FieldDef | undefined =>
  c.schema.fields.find((f) => f.name === name);

/** The values as they are kept. The first that is wrong is named, and then nothing is written (rule 2). */
export function checkedValues(c: Collection, values: Values): Values {
  return Object.fromEntries(
    Object.entries(values).map(([name, v]) => {
      const f = fieldIn(c, name);
      if (f === undefined)
        throw new XinuError('invalid_argument', `${named(name)} is no field of ${c.slug}`, {
          ...{ field: named(name), fields: c.schema.fields.map((x) => x.name) },
        });
      if (v === null || v === undefined) return [name, null];
      const got = checked(f, v);
      if ('wrong' in got) return refuse(name, got.wrong);
      return [name, got.value];
    }),
  );
}
/** What was given as a name, when it has the form of one: anything else could be text from anywhere. */
const named = (name: string): string => (NAME.test(name) ? name : 'a name');
