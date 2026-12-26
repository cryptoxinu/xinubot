import { createECDH, createHash, createPrivateKey } from 'node:crypto';
import { type SigningKey, readKey } from '@xinu/proto/keys';

/**
 * Keys of a made-up installation. Each is worked out from a word that everybody may read, so that no private key lies in
 * the repository, neither open nor packed, and every build finds the same ones again.
 */
export const bytesOf = (seed: string, name: string): Buffer =>
  createHash('sha256').update(`xinu kept ${seed} ${name}`).digest();

export function privateTextOf(seed: string, name: string): string {
  const pair = createECDH('prime256v1');
  const d = bytesOf(seed, name);
  pair.setPrivateKey(d);
  const point = pair.getPublicKey();
  const text = (b: Buffer): string => b.toString('base64url');
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    d: text(d),
    x: text(point.subarray(1, 33)),
    y: text(point.subarray(33)),
  };
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  return key.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
}
export const keyOf = (seed: string, name: string): SigningKey => readKey(privateTextOf(seed, name));
