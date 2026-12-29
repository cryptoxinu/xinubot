import { createHash, createPublicKey, verify } from 'node:crypto';
import type { Json } from '../gen/ts/index.ts';
import { MAX_DEPTH } from './validator.ts';

// The form in which something is signed, and the check of a signature. It loads no validator: those of the whole protocol
// are some 25 MB in memory, and `xinu-house` rests beside them for ever.

/** RFC 8785. Numbers are whole and safe; everything else throws. */
export function canonicalJson(v: Json): string {
  return write(v, 0);
}

function write(v: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw new TypeError('nested too deeply');
  if (v === null || typeof v === 'boolean') return String(v);
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new TypeError('not a safe whole number');
    return String(v === 0 ? 0 : v);
  }
  if (typeof v === 'string') return writeString(v);
  if (Array.isArray(v)) return `[${v.map((x) => write(x, depth + 1)).join(',')}]`;
  if (typeof v !== 'object') throw new TypeError('not a JSON value');
  const object = v as Record<string, unknown>;
  // The default order compares UTF-16 units, as the standard asks.
  const keys = Object.keys(object).sort();
  return `{${keys.map((k) => `${writeString(k)}:${write(object[k], depth + 1)}`).join(',')}}`;
}

function writeString(s: string): string {
  if (!s.isWellFormed()) throw new TypeError('half a surrogate pair');
  return JSON.stringify(s);
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The bytes of a base64url text without padding, or null when it is not in that form or of another length. */
function decode(text: string, length: number): Buffer | null {
  const bytes = Buffer.from(text, 'base64url');
  return bytes.length === length && bytes.toString('base64url') === text ? bytes : null;
}

/** ECDSA P-256 with SHA-256 over the UTF-8 text. Anything malformed is false. */
export function verifySignature(body: string, signature: string, publicKey: string): boolean {
  const point = decode(publicKey, 65);
  const sig = decode(signature, 64);
  if (point === null || sig === null || point[0] !== 4 || !body.isWellFormed()) return false;
  const x = point.subarray(1, 33).toString('base64url');
  const y = point.subarray(33).toString('base64url');
  try {
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
    return verify('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }, sig);
  } catch {
    return false; // not a point on the curve
  }
}

/** Throws for text that is not its own canonical form. */
export function parseCanonical(body: string): Json {
  const value = JSON.parse(body) as Json;
  // This also refuses a key given twice, an escape that is not needed and any space outside a string.
  if (canonicalJson(value) !== body) throw new TypeError('not in canonical form');
  return value;
}
