import { Ajv } from 'ajv';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from './types.ts';

/** Null when the text is JSON of the shape, else what is wrong, without a word of the text. */
export type ShapeCheck = (text: string) => string | null;

/** Throws `invalid_argument` for a schema that cannot be checked, so that no request is paid for its sake. */
export function shapeCheck(schema: JSONSchema): ShapeCheck {
  let check: ReturnType<Ajv['compile']>;
  try {
    check = new Ajv({ strict: false, logger: false }).compile(schema);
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
