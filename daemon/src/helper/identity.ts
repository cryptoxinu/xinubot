import { hkdfSync } from 'node:crypto';
import { type SigningKey, readKey } from '@xinu/proto/keys';
import { XinuError } from '../errors.ts';
import type { IdentityKey } from '../gateway/ports.ts';

/** `value` is base64url of the PKCS #8 form, as Xinu Host stores `daemon.identity`. */
export function identityFrom(value: string): IdentityKey {
  let key: SigningKey;
  try {
    key = readKey(value);
  } catch {
    // The cause could hold a part of the key.
    throw new XinuError('tool_failed', 'the identity key of the daemon cannot be read');
  }
  return {
    publicKey: () => key.publicKey,
    sign: (data) => new Uint8Array(Buffer.from(key.sign(data), 'base64url')),
    derive: (label) => derivedFrom(value, label),
  };
}

/** 32 bytes that follow from a private key under a label, and tell nothing of the key. */
export const derivedFrom = (value: string, label: string): Uint8Array =>
  new Uint8Array(hkdfSync('sha256', Buffer.from(value, 'base64url'), new Uint8Array(0), label, 32));
