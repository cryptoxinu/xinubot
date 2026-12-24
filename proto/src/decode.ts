import cards from '../schema/cards.json' with { type: 'json' };
import common from '../schema/common.json' with { type: 'json' };
import entities from '../schema/entities.json' with { type: 'json' };
import events from '../schema/events.json' with { type: 'json' };
import helper from '../schema/helper.json' with { type: 'json' };
import recipe from '../schema/recipe.json' with { type: 'json' };
import routes from '../schema/routes.json' with { type: 'json' };
import signing from '../schema/signing.json' with { type: 'json' };
import views from '../schema/views.json' with { type: 'json' };
import type { Json, JsonObject } from '../gen/ts/index.ts';
import type { ReceivedTypes } from '../gen/ts/received.ts';
import {
  type Envelope,
  type Node,
  type RawSchema,
  buildSchema,
  refName,
  unionMembers,
  unionTag,
} from './schema.ts';
import { overLimit } from './validator.ts';

const files = { cards, common, entities, events, helper, recipe, routes, signing, views };
const schema = buildSchema(files as unknown as RawSchema);

export class DecodeError extends Error {}

function fail(path: string): never {
  throw new DecodeError(`unexpected value at ${path === '' ? 'the top' : path}`);
}
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads what a daemon sent, which may be newer than this program. A new value of an enum becomes `unknown`, a new
 * member of a union `unknown` with the whole value in `raw`, and a new field is left out. A signed body bends nowhere.
 */
export function decode<K extends keyof ReceivedTypes>(type: K, value: Json): ReceivedTypes[K] {
  if (overLimit(value) !== null) return fail('');
  return named(type, value, '') as ReceivedTypes[K];
}

function named(name: string, v: Json, path: string): Json {
  const envelope = schema.envelopes.get(name);
  if (envelope !== undefined) return frame(envelope, v, path);
  const def = schema.defs.get(name);
  return def === undefined ? fail(path) : read(def.node, v, path, def.closed);
}

function read(n: Node, v: Json, path: string, closed: boolean): Json {
  if (v === null && n['x-nullable'] === true) return null;
  if (n.$ref !== undefined) return named(refName(n.$ref), v, path);
  if (n.const !== undefined) return v === n.const ? v : fail(path);
  if (n['x-json'] === true) return n.type === 'object' && !isObject(v) ? fail(path) : v;
  if (n.oneOf !== undefined) return union(n, v, path, closed);
  if (n.anyOf !== undefined) return either(n.anyOf, v, path, closed);
  switch (n.type) {
    case 'object':
      return isObject(v) ? fields(n, v, path, closed) : fail(path);
    case 'array':
      return Array.isArray(v) ? v.map((x, i) => read(n.items ?? {}, x, `${path}/${i}`, closed)) : fail(path);
    case 'integer':
      return Number.isSafeInteger(v) ? v : fail(path);
    case 'number':
      return typeof v === 'number' ? v : fail(path);
    case 'boolean':
      return typeof v === 'boolean' ? v : fail(path);
    case 'string':
      if (typeof v !== 'string') return fail(path);
      if (n.enum === undefined || n.enum.includes(v)) return v;
      return closed ? fail(path) : 'unknown';
    case undefined:
    default:
      return fail(path);
  }
}

/** Its members are of different JSON types, so at most one of them reads the value. */
function either(members: readonly Node[], v: Json, path: string, closed: boolean): Json {
  const typeOf = (m: Node): string | undefined =>
    m.$ref === undefined ? m.type : schema.defs.get(refName(m.$ref))?.node.type;
  const member = members.find((m) => typeOf(m) === (isObject(v) ? 'object' : typeof v));
  return member === undefined ? fail(path) : read(member, v, path, closed);
}

function fields(n: Node, v: JsonObject, path: string, closed: boolean): JsonObject {
  const known = n.properties ?? {};
  if (closed && Object.keys(v).some((k) => !Object.hasOwn(known, k))) return fail(path);
  const out: JsonObject = {};
  for (const [name, p] of Object.entries(known)) {
    const x = Object.hasOwn(v, name) ? v[name] : undefined;
    if (x !== undefined) out[name] = read(p, x, `${path}/${name}`, closed);
    else if (n.required?.includes(name) === true) return fail(`${path}/${name}`);
  }
  const choice = n['x-exactlyOne'];
  if (choice !== undefined && choice.filter((name) => Object.hasOwn(out, name)).length !== 1)
    return fail(path);
  return out;
}

function union(n: Node, v: Json, path: string, closed: boolean): Json {
  const tag = unionTag(schema, n) ?? '';
  if (!isObject(v) || typeof v[tag] !== 'string') return fail(path);
  const member = unionMembers(schema, n).find(([value]) => value === v[tag]);
  if (member !== undefined) return named(member[1], v, path);
  return closed ? fail(path) : { type: 'unknown', kind: 'unknown', channel: 'unknown', raw: v };
}

function frame(e: Envelope, v: Json, path: string): Json {
  if (!isObject(v)) return fail(path);
  const tag = v[e.tag];
  const content = v[e.content];
  if (typeof tag !== 'string') return fail(path);
  const outer = named(e.fields, v, path) as JsonObject;
  const type = Object.hasOwn(e.members, tag) ? e.members[tag] : undefined;
  if (type === undefined) return { ...outer, [e.tag]: 'unknown', raw: v };
  if (content === undefined) return fail(`${path}/${e.content}`);
  return { ...outer, [e.tag]: tag, [e.content]: named(type, content, `${path}/${e.content}`) };
}
