import type { Json, JsonObject } from '@xinu/proto';

// What `xinud` and `xinu-near` say to each other, one JSON object a line (docs/plan/lanes/L92-near-seam.md).

export const MOST_BYTES = 256 * 1024;
/** Of an answer in base64. */
const MOST_BASE64 = Math.ceil(MOST_BYTES / 3) * 4;
/** Of what the device says of the type of its answer. */
export const LONGEST_TYPE = 200;
/** One line of the program: an answer with all that stands beside it. */
export const MOST_LINE = 512 * 1024;
/** From the dial to the last byte. */
export const MOST_MS = 10_000;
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
  /**
   * Over TLS, with a device that has made its certificate itself: it calls itself `name` in it, and with a `pin` it is the
   * certificate of this print. Until that is seen nothing of the request goes out. Without it the request is plain HTTP.
   */
  cert?: { name: string; pin: string | null };
  /** So long at most, from the dial to the last byte. Without it `MOST_MS`. */
  ms?: number;
  /** The end of that time by the clock of this Mac. After it nothing goes out: a Mac that slept has a timer that did too. */
  by: number;
}
/** Why nothing came back. The first five: the address or its certificate was refused, and nothing was sent to it. */
export const WHYS = [
  ...(['ways_unknown', 'router', 'this_mac', 'not_home', 'stranger'] as const),
  ...(['no_answer', 'redirect', 'too_large', 'not_http'] as const),
];
export type Why = (typeof WHYS)[number];
/** `seal`: over TLS, the print of the certificate that it has shown. */
export type Answer =
  { id: number; status: number; type: string; body: string; seal?: string } | { id: number; failed: Why };
export type FromNear = { event: 'ready' } | Answer;

const NAME = /^[A-Za-z0-9-]{1,64}$/;
/** What the program writes itself. */
const ITS_OWN = /^(?:host|connection|content-length|transfer-encoding|upgrade|expect|te|trailer)$/i;
export const isItsOwn = (header: string): boolean => ITS_OWN.test(header);
const VALUE = /^[\x20-\x7e]{0,4096}$/;
const PATH = /^\/[\x21-\x7e]{0,4095}$/;
/** The SHA-256 of a certificate. */
const PRINT = /^[0-9a-f]{64}$/;
const METHODS: readonly unknown[] = ['GET', 'POST', 'PUT'] satisfies Method[];

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isUpTo = (v: unknown, most: number): boolean => isText(v) && v.length <= most;
const isStatus = (v: unknown): boolean => Number.isSafeInteger(v) && Number(v) >= 100 && Number(v) <= 599;
const isPrint = (v: unknown): boolean => isText(v) && PRINT.test(v);
const isCert = (v: Json | undefined): boolean =>
  v === undefined ||
  (isObject(v) && isText(v['name']) && NAME.test(v['name']) && (v['pin'] === null || isPrint(v['pin'])));
const isHeader = (v: Json): boolean =>
  Array.isArray(v) &&
  v.length === 2 &&
  isText(v[0]) &&
  isText(v[1]) &&
  NAME.test(v[0]) &&
  !isItsOwn(v[0]) &&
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
  const { id, op, address, method, path, headers, body, ms = MOST_MS, by } = m;
  const forms: Record<string, boolean> = {
    id: Number.isSafeInteger(id),
    op: op === 'send',
    address: isText(address),
    interface: isText(m['interface']),
    method: METHODS.includes(method),
    path: isText(path) && PATH.test(path),
    headers: Array.isArray(headers) && headers.every(isHeader),
    body: body === null || (isText(body) && method !== 'GET'),
    cert: isCert(m['cert']),
    ms: typeof ms === 'number' && ms > 0 && ms <= MOST_MS,
    by: typeof by === 'number' && by > 0,
  };
  const bad = Object.keys(forms).filter((name) => forms[name] !== true);
  if (bad.length > 0) throw new TypeError(`a request with another form: ${bad.join(', ')}`);
  return m as unknown as Send;
}
/**
 * The program reads the bytes of a stranger, so of what it says itself no more is taken than what it may say: a status of
 * HTTP, and an answer that is no larger than it was allowed to be.
 */
export function fromNear(line: string): FromNear {
  const m = objectOf(line);
  if (m['event'] === 'ready') return { event: 'ready' };
  const isAnswer =
    Number.isSafeInteger(m['id']) &&
    ('failed' in m
      ? (WHYS as readonly unknown[]).includes(m['failed'])
      : isStatus(m['status']) &&
        isUpTo(m['type'], LONGEST_TYPE) &&
        isUpTo(m['body'], MOST_BASE64) &&
        (m['seal'] === undefined || isPrint(m['seal'])));
  if (!isAnswer) throw new TypeError('an answer with another form');
  return m as unknown as Answer;
}
