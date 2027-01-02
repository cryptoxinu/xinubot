import { isDeepStrictEqual } from 'node:util';
import { Ajv } from 'ajv';
import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from './types.ts';

/** Null when the text is JSON of the shape, else what is wrong, without a word of the text. */
export type ShapeCheck = (text: string) => string | null;

/**
 * Throws `invalid_argument` for a schema that cannot be checked, so that no request is paid for its sake. `mayHaveMore`: a
 * field too many in a closed object is no fault, and all else is checked as strictly. `onlyAsked` takes it out.
 */
export function shapeCheck(schema: JSONSchema, mayHaveMore = false): ShapeCheck {
  let check: ReturnType<Ajv['compile']>;
  try {
    check = new Ajv({ strict: false, logger: false, removeAdditional: mayHaveMore }).compile(schema);
  } catch {
    throw new XinuError('invalid_argument', 'the schema of the answer is not valid');
  }
  // Such a check gives a promise, which is no yes, and its no would be caught by nobody.
  if ('$async' in check && check.$async === true)
    throw new XinuError('invalid_argument', 'the schema of the answer must not be asynchronous');
  return (text) => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return 'it is not JSON';
    }
    if (check(value) === true) return null;
    return `it breaks the rule ${check.errors?.[0]?.keyword ?? 'of its schema'}`;
  };
}

/** Each name of a field gets a number before it, as JSON.parse shows only the last of two with one name. */
const numbered = (text: string): string => {
  let n = 0;
  return text.replace(/"((?:[^"\\]|\\.)*")(\s*:)?/g, (all, rest: string, colon?: string) =>
    colon === undefined ? all : `"${n++} ${rest}${colon}`,
  );
};
const nameOf = (key: string): string => key.slice(key.indexOf(' ') + 1);

/** The value without these numbers. Undefined: a field in it stands there twice, with two values. */
function once(v: Json): Json | undefined {
  if (typeof v !== 'object' || v === null) return v;
  if (Array.isArray(v)) {
    const all = v.map(once);
    return all.some((x) => x === undefined) ? undefined : (all as Json[]);
  }
  const found = new Map<string, Json>();
  for (const [key, x] of Object.entries(v)) {
    const [name, one] = [nameOf(key), once(x)];
    if (one === undefined || (found.has(name) && !isDeepStrictEqual(found.get(name), one))) return undefined;
    found.set(name, one);
  }
  return Object.fromEntries(found);
}

/**
 * An answer that has passed `shapeCheck`, with the fields that were asked for and no other. Null: one of them has two
 * values, side by side or further in, so nobody can tell which of the two readings is meant.
 */
export function onlyAsked(text: string, schema: JSONSchema): string | null {
  const asked = Object.keys((schema['properties'] ?? {}) as Record<string, unknown>);
  const found = new Map<string, Json>();
  const isClear = (v: Json): boolean => {
    if (typeof v !== 'object' || v === null) return true;
    if (Array.isArray(v)) return v.every(isClear);
    return Object.entries(v).every(([key, x]) => {
      const name = nameOf(key);
      if (!asked.includes(name)) return isClear(x);
      const one = once(x);
      if (one === undefined || (found.has(name) && !isDeepStrictEqual(found.get(name), one))) return false;
      found.set(name, one);
      return true;
    });
  };
  try {
    return isClear(JSON.parse(numbered(text)) as Json) ? JSON.stringify(Object.fromEntries(found)) : null;
  } catch {
    return null;
  }
}

const TYPES = ['string', 'number', 'integer', 'boolean', 'null', 'object', 'array'];
const KNOWN = [
  'type',
  'title',
  'description',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
];
const DEEPEST = 10;
const LONGEST = 15_000;

/**
 * Whether every vendor's own structured output takes this schema: closed objects with all their fields required, lists
 * and plain values, from the vendors' pages of 2026-12-23. Any other valid schema is asked for in words instead.
 */
export function isPlain(schema: JSONSchema): boolean {
  const plain = (v: unknown, depth: number): boolean => {
    if (typeof v !== 'object' || v === null || Array.isArray(v) || depth > DEEPEST) return false;
    const s = v as Record<string, unknown>;
    if (Object.keys(s).some((k) => !KNOWN.includes(k))) return false;
    if (typeof s['type'] !== 'string' || !TYPES.includes(s['type'])) return false;
    if (s['enum'] !== undefined && !(s['enum'] as unknown[]).every((x) => typeof x === 'string'))
      return false;
    if (s['type'] === 'array') return plain(s['items'], depth + 1);
    if (s['type'] !== 'object') return true;
    const fields = Object.entries((s['properties'] ?? {}) as Record<string, unknown>);
    const required = (s['required'] ?? []) as string[];
    return (
      s['additionalProperties'] === false &&
      fields.length > 0 &&
      fields.every(([name, field]) => required.includes(name) && plain(field, depth + 1))
    );
  };
  return schema['type'] === 'object' && JSON.stringify(schema).length <= LONGEST && plain(schema, 1);
}

/** For a program without a native structured-output parameter. */
export const schemaPrompt = (schema: JSONSchema): string =>
  `Answer with one JSON value and nothing else. It must match this JSON Schema:\n${JSON.stringify(schema)}`;
