import { createHmac } from 'node:crypto';
import type {
  ActionContent,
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
  validateSeriesApprovalBody,
  validatePairingAnswer,
  validatePairingBody,
  validateVaultAsk,
  validateVaultOffer,
  validateVaultSaid,
} from '../gen/ts/validators.ts';
import { canonicalJson, parseCanonical, sha256Hex } from './canonical.ts';

export { canonicalJson, sha256Hex, verifySignature } from './canonical.ts';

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
  const signed = [
    validateApprovalBody,
    validateSeriesApprovalBody,
    validateGrantBody,
    validateOwnerBody,
  ].some((is) => is(value));
  if (!signed) throw new TypeError('not a signed body');
  const typed = value as unknown as SignedBody;
  if (!(expected as readonly string[]).includes(typed.kind)) throw new TypeError('another kind of body');
  return typed as Extract<SignedBody, { kind: K }>;
}
