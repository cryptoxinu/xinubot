import type { Json, JsonObject } from '@xinu/proto';

/** The conversations of a withdrawal, given as the first parameter. */
export const inThreads = 'IN (SELECT value FROM json_each(?1))';
export const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const parsed = (v: unknown): Json => JSON.parse(String(v)) as Json;
export const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
