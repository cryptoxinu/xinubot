import { Ajv } from 'ajv';
import type { JSONSchema } from './types.ts';

/** Null when the text is JSON of this shape, else what is wrong, without a word of the text. */
export function shapeFault(schema: JSONSchema, text: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'it is not JSON';
  }
  const check = new Ajv({ strict: false, logger: false }).compile(schema);
  if (check(value) === true) return null;
  return `it breaks the rule ${check.errors?.[0]?.keyword ?? 'of its schema'}`;
}

/** The providers' own structured output wants every object closed; an open one can come back empty without an error. */
export function isClosed(schema: unknown): boolean {
  if (typeof schema !== 'object' || schema === null) return true;
  if (Array.isArray(schema)) return schema.every(isClosed);
  const s = schema as Record<string, unknown>;
  if (s['type'] === 'object' && s['additionalProperties'] !== false) return false;
  return Object.values(s).every(isClosed);
}
