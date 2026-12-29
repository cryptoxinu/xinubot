import { createHash, createHmac, createPublicKey, verify } from 'node:crypto';
import type {
  ActionContent,
  Json,
  JsonObject,
  PairingAnswer,
  PairingBody,
  PairingOffer,
  SignedBody,
  SignedKind,
  VaultAsk,
  VaultOffer,
  VaultSaid,
} from '../gen/ts/index.ts';
import {
  validateApprovalBody,
  validateGrantBody,
  validateOwnerBody,
  validatePairingAnswer,
  validatePairingBody,
  validateVaultAsk,
  validateVaultOffer,
  validateVaultSaid,
} from '../gen/ts/validators.ts';
import { MAX_DEPTH } from './validator.ts';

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

/**
 * Whether the digests on a sheet name each term that is signed with it, and none twice. The others on it are of terms
 * that stay as they were signed.
 */
export function namesItsTerms(digests: readonly string[], terms: readonly string[]): boolean {
  const named = new Set(digests);
  const signed = new Set(terms.map(sha256Hex));
  return named.size === digests.length && signed.size === terms.length && signed.isSubsetOf(named);
}

/** The value of `actions.digest`. */
export function actionDigest(c: ActionContent): string {
  return sha256Hex(canonicalJson(c as unknown as JsonObject));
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

/** What `proof` signs: every other field of the offer. */
export function offerProofText(o: PairingOffer): string {
  const signed: Partial<PairingOffer> = { ...o };
  delete signed.proof;
  return canonicalJson(signed as unknown as JsonObject);
}

/** HMAC-SHA256 as base64url. */
export function hostTag(secret: Uint8Array, daemonKeyHash: string, offerId: string): string {
  return createHmac('sha256', secret).update(canonicalJson({ daemonKeyHash, offerId })).digest('base64url');
}

/** What a restored daemon answers for a device whose secret it holds: HMAC-SHA256 as base64url. */
export function successorProof(secret: Uint8Array, o: { nonce: string; daemonKeyHash: string }): string {
  const { nonce, daemonKeyHash } = o;
  return createHmac('sha256', secret).update(canonicalJson({ daemonKeyHash, nonce })).digest('base64url');
}

/** What a device answers that goes on with its take after a lost line (R-199). `key`: the 32 bytes of `resumeHash`. */
export function resumeProof(
  key: Uint8Array,
  { computer, takeId, gen, fresh }: { computer: string; takeId: string; gen: number; fresh: string },
): string {
  return createHmac('sha256', key)
    .update(canonicalJson({ computer, fresh, gen, takeId }))
    .digest('base64url');
}

function parseCanonical(body: string): Json {
  const value = JSON.parse(body) as Json;
  // This also refuses a key given twice, an escape that is not needed and any space outside a string.
  if (canonicalJson(value) !== body) throw new TypeError('not in canonical form');
  return value;
}

/** What `POST /pair/complete` takes. Throws as `parseSignedBody` does. */
export function parsePairing(body: string): PairingBody | PairingAnswer {
  const value = parseCanonical(body);
  if (validatePairingBody(value) || validatePairingAnswer(value)) return value;
  throw new TypeError('not a pairing body');
}

/** What a device that wants to be let into the vault has signed. Throws as `parseSignedBody` does. */
export function parseVaultAsk(body: string): VaultAsk {
  const value = parseCanonical(body);
  if (validateVaultAsk(value)) return value;
  throw new TypeError('no device asks here');
}

/** What Xinu Host says of the public halves of the vault. Throws as `parseSignedBody` does. */
export function parseVaultSaid(body: string): VaultSaid {
  const value = parseCanonical(body);
  if (validateVaultSaid(value)) return value;
  throw new TypeError('no word of Xinu Host');
}

/** The key that Xinu Host made for one act on one item. Throws as `parseSignedBody` does. */
export function parseVaultOffer(body: string): VaultOffer {
  const value = parseCanonical(body);
  if (validateVaultOffer(value)) return value;
  throw new TypeError('no offer of Xinu Host');
}

/** Throws for text that is not its own canonical form, an unknown field, and a kind that is not in `expected`. */
export function parseSignedBody<K extends SignedKind>(
  body: string,
  expected: readonly K[],
): Extract<SignedBody, { kind: K }> {
  const value = parseCanonical(body);
  const signed = [validateApprovalBody, validateGrantBody, validateOwnerBody].some((is) => is(value));
  if (!signed) throw new TypeError('not a signed body');
  const typed = value as unknown as SignedBody;
  if (!(expected as readonly string[]).includes(typed.kind)) throw new TypeError('another kind of body');
  return typed as Extract<SignedBody, { kind: K }>;
}
