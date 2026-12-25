import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import type { PushBody, PushSealed } from '@xinu/proto';
import { XinuError } from '../../errors.ts';

const CURVE = 'prime256v1';
const POINT = 65;
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64url');

/** What a test fixes, to compare the box with the shared vector. */
export interface SealWith {
  /** The private scalar of the sender's key of this one push. */
  secret: Uint8Array;
  nonce: Uint8Array;
}

/** Whether a phone gave a key that something can be sealed for. */
export function isPushKey(text: string): boolean {
  const point = Buffer.from(text, 'base64url');
  if (point.length !== POINT || point[0] !== 4) return false;
  try {
    publicOf(point);
    return true;
  } catch {
    return false;
  }
}

/**
 * Seals the words of a push for one device. Each push has a key of its own, so nothing the daemon keeps opens it again,
 * and the device's id is part of the key, so a box for one pairing opens in no other.
 */
export function seal(
  to: { deviceId: string; pushKey: string },
  id: string,
  body: PushBody,
  using: SealWith = { secret: ephemeral(), nonce: randomBytes(12) },
): PushSealed {
  const device = Buffer.from(to.pushKey, 'base64url');
  if (!isPushKey(to.pushKey))
    throw new XinuError('invalid_argument', 'the push key of the device is no P-256 point');
  const own = createECDH(CURVE);
  own.setPrivateKey(using.secret);
  const epk = own.getPublicKey();
  const shared = diffieHellman({ privateKey: privateOf(using.secret, epk), publicKey: publicOf(device) });
  const key = Buffer.from(hkdfSync('sha256', shared, epk, `xinu-push-v1|${to.deviceId}`, 32));
  const cipher = createCipheriv('aes-256-gcm', key, using.nonce).setAAD(Buffer.from(id));
  const box = Buffer.concat([cipher.update(JSON.stringify(body)), cipher.final(), cipher.getAuthTag()]);
  key.fill(0);
  shared.fill(0);
  return { v: 1, id, epk: b64(epk), nonce: b64(using.nonce), box: b64(box) };
}

function ephemeral(): Uint8Array {
  const e = createECDH(CURVE);
  e.generateKeys();
  // The scalar can come out with leading zeros left away.
  return Buffer.from(e.getPrivateKey('hex').padStart(64, '0'), 'hex');
}

const coordinates = (point: Uint8Array): { x: string; y: string } => ({
  x: b64(point.subarray(1, 33)),
  y: b64(point.subarray(33)),
});
const publicOf = (point: Uint8Array) =>
  createPublicKey({ key: { kty: 'EC', crv: 'P-256', ...coordinates(point) }, format: 'jwk' });
const privateOf = (secret: Uint8Array, point: Uint8Array) =>
  createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: b64(secret), ...coordinates(point) },
    format: 'jwk',
  });
