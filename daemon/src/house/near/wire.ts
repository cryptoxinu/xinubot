import type { Json, JsonObject } from '@xinu/proto';

// What `xinud` and `xinu-near` say to each other, one JSON object a line (docs/plan/lanes/L92-near-seam.md).

export const MOST_BYTES = 256 * 1024;
export type Method = 'GET' | 'POST' | 'PUT';
export interface Send {
  id: number;
  op: 'send';
  /** The one that the device announces now. */
  address: string;
  /** The interface of this Mac on which it was heard. */
  interface: string;
  method: Method;
  path: string;
  headers: readonly (readonly [string, string])[];
  /** Base64. */
  body: string | null;
}
/** Why nothing came back. The first four: the address was refused, and nothing was sent to it. */
export const WHYS = [
  ...(['ways_unknown', 'router', 'this_mac', 'not_home'] as const),
  ...(['no_answer', 'redirect', 'too_large', 'not_http'] as const),
];
export type Why = (typeof WHYS)[number];
export type Answer = { id: number; status: number; type: string; body: string } | { id: number; failed: Why };
export type FromNear = { event: 'ready' } | Answer;

const NAME = /^[A-Za-z0-9-]{1,64}$/;
/** What the program writes itself. */
const ITS_OWN = /^(?:host|connection|content-length|transfer-encoding|upgrade|expect|te|trailer)$/i;
const VALUE = /^[\x20-\x7e]{0,4096}$/;
const PATH = /^\/[\x21-\x7e]{0,4095}$/;
const METHODS: readonly unknown[] = ['GET', 'POST', 'PUT'] satisfies Method[];

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isHeader = (v: Json): boolean =>
  Array.isArray(v) &&
  v.length === 2 &&
  isText(v[0]) &&
  isText(v[1]) &&
  NAME.test(v[0]) &&
  !ITS_OWN.test(v[0]) &&
  VALUE.test(v[1]);

/** Throws for a line of another form. It never says what stood there, as `JSON.parse` does: a key may be in it. */
export function objectOf(line: string): JsonObject {
  let m: unknown;
  try {
    m = JSON.parse(line);
  } catch {
    m = null;
  }
  if (!isObject(m)) throw new TypeError('a line that is no object');
  return m;
}
export function toNear(line: string): Send {
  const m = objectOf(line);
  const { id, op, address, method, path, headers, body } = m;
  const forms: Record<string, boolean> = {
    id: Number.isSafeInteger(id),
    op: op === 'send',
    address: isText(address),
    interface: isText(m['interface']),
    method: METHODS.includes(method),
    path: isText(path) && PATH.test(path),
    headers: Array.isArray(headers) && headers.every(isHeader),
    body: body === null || (isText(body) && method !== 'GET'),
  };
  const bad = Object.keys(forms).filter((name) => forms[name] !== true);
  if (bad.length > 0) throw new TypeError(`a request with another form: ${bad.join(', ')}`);
  return m as unknown as Send;
}
export function fromNear(line: string): FromNear {
  const m = objectOf(line);
  if (m['event'] === 'ready') return { event: 'ready' };
  const isAnswer =
    Number.isSafeInteger(m['id']) &&
    ('failed' in m
      ? (WHYS as readonly unknown[]).includes(m['failed'])
      : Number.isSafeInteger(m['status']) && isText(m['type']) && isText(m['body']));
  if (!isAnswer) throw new TypeError('an answer with another form');
  return m as unknown as Answer;
}
