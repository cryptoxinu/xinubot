import { createHash } from 'node:crypto';
import type { JsonObject, Proof, ProofBody } from '@xinu/proto';
import { keyHashOf, keyIdOf } from '@xinu/proto/keys';
import { canonicalJson, verifySignature } from '@xinu/proto/signing';
import { answerText } from '@xinu/proto/wire';
import type { IdentityKey } from './ports.ts';

export const hexDigest = (data: string | Uint8Array): string =>
  createHash('sha256').update(data).digest('hex');

export const signText = (key: IdentityKey, text: string): string =>
  Buffer.from(key.sign(Buffer.from(text))).toString('base64url');

export const signAnswer = (key: IdentityKey, a: { nonce: string; status: number; body: string }): string =>
  signText(key, answerText(a));

/** The daemon's word on a purge, a revoked device or a retired key. L34 calls it for each ledger line. */
export function signProof(key: IdentityKey, b: ProofBody): Proof {
  return { keyId: keyIdOf(key.publicKey()), sig: signText(key, canonicalJson(b as unknown as JsonObject)) };
}

/** Whether one of these keys, the present or a former one, signed the proof. */
export function proofHolds(b: ProofBody, proof: Proof, keys: readonly string[]): boolean {
  const pub = keys.find((k) => keyIdOf(k) === proof.keyId);
  return pub !== undefined && verifySignature(canonicalJson(b as unknown as JsonObject), proof.sig, pub);
}

export const daemonKeyHash = (key: IdentityKey): string => keyHashOf(key.publicKey());
