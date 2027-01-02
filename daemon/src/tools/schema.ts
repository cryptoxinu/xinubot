import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { Ajv, type ErrorObject, type ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { JSONSchema, ToolSchema } from '../models/types.ts';
import type { Tool } from './types.ts';

export const MAX_ARGS_BYTES = 256 * 1024;
const MAX_FAULTS = 3;

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const childrenOf = (schema: JSONSchema): JsonObject =>
  isObject(schema['properties']) ? schema['properties'] : {};
const requiredOf = (schema: JSONSchema): string[] =>
  Array.isArray(schema['required']) ? schema['required'].filter((x) => typeof x === 'string') : [];

/** The operations that a model may name. */
export const openOperations = (tool: Tool): string[] =>
  Object.entries(tool.operations)
    .filter(([, o]) => o.engineOnly !== true)
    .map(([name]) => name);

/** Keywords that hold words for a reader. */
const PROSE = new Set(['description', 'title', 'examples', 'default', '$comment', 'markdownDescription']);
/** Keywords whose keys are names and not keywords. */
const NAMED = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);

/** A schema without any words of its author, for a tool from outside (R-115). */
export function withoutProse(schema: JSONSchema): JSONSchema {
  const strip = (v: Json): Json => (Array.isArray(v) ? v.map(strip) : isObject(v) ? withoutProse(v) : v);
  const entries = Object.entries(schema).flatMap(([k, v]): [string, Json][] => {
    if (PROSE.has(k)) return [];
    if (NAMED.has(k) && isObject(v))
      return [[k, Object.fromEntries(Object.entries(v).map(([name, s]) => [name, strip(s)]))]];
    return [[k, k === 'enum' || k === 'const' ? v : strip(v)]];
  });
  return Object.fromEntries(entries);
}

/** Keywords that only narrow a value. They stay in the check, whose words name the limit to whoever passes it. */
const BOUNDS = new Set([
  ...['minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems', 'pattern', 'minimum', 'maximum'],
  ...['properties', 'required', 'additionalProperties'],
]);
/** A field without its limits and without what `shapeOf` tells of it: each request pays for every word. */
const brief = (field: Json): Json =>
  isObject(field)
    ? Object.fromEntries(
        Object.entries(field)
          .filter(([k]) => !BOUNDS.has(k))
          .map(([k, v]) => [k, k === 'items' ? brief(v) : v]),
      )
    : field;

/** What is inside a field, in one line: `{from, to}`, `[{label, state: todo|done}]`, or nothing for a plain one. */
function shapeOf(field: Json, inside = false): string {
  if (!isObject(field)) return '';
  if (field['type'] === 'object' && 'properties' in field) {
    const required = requiredOf(field);
    const parts = Object.entries(childrenOf(field)).map(
      ([name, f]) => `${name}${required.includes(name) ? '' : '?'}${shapeOf(f, true)}`,
    );
    return `{${parts.join(', ')}}`;
  }
  if (field['type'] === 'array') {
    const each = shapeOf(field['items'] ?? null, inside).replace(/^: /, '');
    return each === '' ? '' : `[${each}]`;
  }
  // One of the outermost fields has its choices in the schema.
  return inside && Array.isArray(field['enum'])
    ? `: ${field['enum'].map((x) => JSON.stringify(x).replaceAll('"', '')).join('|')}`
    : '';
}

/** An operation in one line: `create(title, at, note?)`. `shape` says what is inside a field. */
export function usageOf(
  operation: string,
  schema: JSONSchema,
  shape: (field: Json, name: string) => string = (field) => shapeOf(field, true),
): string {
  const required = requiredOf(schema);
  const fields = Object.entries(childrenOf(schema)).map(
    ([name, field]) => `${name}${required.includes(name) ? '' : '?'}${shape(field, name)}`,
  );
  return `${operation}(${fields.join(', ')})`;
}

/** From so many characters on, what is inside a field is told once. */
const LONG_SHAPE = 200;
/**
 * The operations behind the first `full`, a line for each. What is inside a long field that an operation before it has too,
 * whole or in its own line, is not told again: `update(slug, automation: as in create)`.
 */
export function usagesOf(
  operations: readonly { operation: string; parameters: JSONSchema }[],
  full: number,
): string[] {
  const first = new Map<string, string>();
  const keyOf = (name: string, field: Json): string => JSON.stringify([name, field]);
  return operations.flatMap(({ operation, parameters }, i) => {
    const line = usageOf(operation, parameters, (field, name) => {
      const shape = shapeOf(field, true);
      const before = first.get(keyOf(name, field));
      return shape.length < LONG_SHAPE || before === undefined ? shape : `: as in ${before}`;
    });
    for (const [name, field] of Object.entries(childrenOf(parameters))) {
      const key = keyOf(name, field);
      if (!first.has(key)) first.set(key, operation);
    }
    return i < full ? [] : [line];
  });
}

/**
 * One function for each tool: a required `op`, and the fields of every operation as optional ones. The exact shape is
 * checked in code, as models follow a flat schema better than a choice between several.
 */
export function modelSchema(tool: Tool): ToolSchema {
  const outside = tool.localSummary !== undefined;
  const ops = openOperations(tool);
  const fields: Record<string, Json[]> = {};
  const uses = ops.map((op) => {
    const schema = tool.operations[op]?.schema ?? {};
    for (const [name, whole] of Object.entries(childrenOf(schema))) {
      const field = outside ? whole : brief(whole);
      const seen = (fields[name] ??= []);
      if (!seen.some((s) => canonicalJson(s) === canonicalJson(field))) seen.push(field);
    }
    return usageOf(op, schema, (whole) => (outside ? '' : shapeOf(whole)));
  });
  const merged = Object.fromEntries(
    Object.entries(fields).map(([name, seen]) => [
      name,
      seen.length === 1 ? (seen[0] ?? {}) : { anyOf: seen },
    ]),
  );
  const parameters: JSONSchema = {
    type: 'object',
    properties: { op: { type: 'string', enum: ops, description: uses.join('; ') }, ...merged },
    required: ['op'],
    additionalProperties: false,
  };
  return {
    name: tool.name,
    description: tool.localSummary ?? tool.description,
    parameters: outside
      ? {
          ...parameters,
          properties: {
            op: { type: 'string', enum: ops },
            ...childrenOf(withoutProse({ properties: merged })),
          },
        }
      : parameters,
    ...(tool.vendorTool === undefined ? {} : { vendorTool: tool.vendorTool }),
  };
}

const RULES = { strict: false, logger: false, allErrors: true } as const;
const ajv = new Ajv(RULES);
/** For schemas that say so, which are those of servers (L28a). */
export const DIALECT_2020 = 'https://json-schema.org/draft/2020-12/schema';
let newer: Ajv2020 | null = null;
const ajvOf = (schema: JSONSchema): Pick<Ajv, 'compile'> =>
  schema['$schema'] === DIALECT_2020 ? (newer ??= new Ajv2020(RULES)) : ajv;
const checks = new WeakMap<JSONSchema, ValidateFunction>();

/** An object that says nothing about other fields takes none: what the owner approves is what the tool gets. */
const closed = (schema: JSONSchema): JSONSchema =>
  'additionalProperties' in schema || 'patternProperties' in schema
    ? schema
    : { ...schema, additionalProperties: false };

function told(e: ErrorObject): string {
  const where = e.instancePath === '' ? 'the arguments' : e.instancePath.slice(1).replaceAll('/', '.');
  const extra = (e.params as { additionalProperty?: unknown }).additionalProperty;
  if (typeof extra === 'string') return `${where}: there is no field ${JSON.stringify(extra.slice(0, 40))}`;
  return `${where} ${e.message ?? 'are wrong'}`;
}

/** Null when these are arguments of that shape, else what is wrong, for the model to read. */
export function argsFault(schema: JSONSchema, args: unknown): string | null {
  if (!isObject(args)) return 'the arguments must be an object';
  if (Buffer.byteLength(JSON.stringify(args)) > MAX_ARGS_BYTES) return 'the arguments are over 256 KB';
  let check = checks.get(schema);
  if (check === undefined) {
    try {
      check = ajvOf(schema).compile(closed(schema));
    } catch {
      return 'the schema of this tool cannot be read, so it cannot be called';
    }
    checks.set(schema, check);
  }
  if (check(args) === true) return null;
  return (check.errors ?? []).slice(0, MAX_FAULTS).map(told).join('; ');
}

/** Arguments as one text with the keys in order. Unlike what is signed, they may hold a fraction or half a character. */
export const argsText = (args: Json): string =>
  JSON.stringify(args, (_, v: Json) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
