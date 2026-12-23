import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { XinuError } from '../errors.ts';
import type { IdentityKey } from './ports.ts';

/** `value` is base64url of the PKCS #8 form, as Xinu Host stores `daemon.identity`. */
export function identityFrom(value: string): IdentityKey {
  let key;
  try {
    key = createPrivateKey({ key: Buffer.from(value, 'base64url'), format: 'der', type: 'pkcs8' });
  } catch {
    // The cause could hold a part of the key.
    throw new XinuError('tool_failed', 'the identity key of the daemon cannot be read');
  }
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    throw new XinuError('tool_failed', 'the identity key of the daemon is of another kind');
  const { x = '', y = '' } = createPublicKey(key).export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(x, 'base64url'),
    Buffer.from(y, 'base64url'),
  ]).toString('base64url');
  return {
    publicKey: () => point,
    sign: (data) => new Uint8Array(sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' })),
  };
}

/** The id of a key: base64url of the SHA-256 of its public bytes. */
export const keyIdOf = (publicKey: string): string =>
  createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('base64url');
