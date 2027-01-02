import {
  type KeyObject,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  sign,
} from 'node:crypto';

/** A P-256 key pair that lives in this process, with the encodings of the wire. */
export interface SigningKey {
  /** The 65-byte point as base64url. */
  publicKey: string;
  keyId: string;
  /** ECDSA with SHA-256, `r` and `s` in 64 bytes as base64url. A text is signed as its UTF-8 bytes. */
  sign(data: string | Uint8Array): string;
  /** For the 0600 file of a command line or a development build: never for a log or a wire. */
  privateText(): string;
}

/** base64url of the SHA-256 of the public key bytes. */
export function keyIdOf(publicKey: string): string {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('base64url');
}

/** Hex of the same digest: what a QR code and a pairing body carry for the daemon. */
export function keyHashOf(publicKey: string): string {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex');
}

function wrap(key: KeyObject): SigningKey {
  const { x = '', y = '' } = key.export({ format: 'jwk' });
  const point = [Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')];
  const publicKey = Buffer.concat(point).toString('base64url');
  return {
    publicKey,
    keyId: keyIdOf(publicKey),
    sign: (data) =>
      sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
    privateText: () => key.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
  };
}

export function newKey(): SigningKey {
  return wrap(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey);
}

/** Reads what `privateText` gave. Throws when it is not a P-256 key. */
export function readKey(privateText: string): SigningKey {
  const key = createPrivateKey({
    key: Buffer.from(privateText, 'base64url'),
    format: 'der',
    type: 'pkcs8',
  });
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new TypeError('not a P-256 key');
  return wrap(key);
}

/** What comes before the 32 bytes of an Ed25519 key in PKCS #8. */
const ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** The public link key, as 64 hexadecimal digits, of the 32 bytes of a private one (R-352). */
export function linkKeyOf(secret: Uint8Array): string {
  const key = createPrivateKey({ key: Buffer.concat([ED25519, secret]), format: 'der', type: 'pkcs8' });
  return createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
}

/** The private link key that both sides work out from the bytes of a pairing code. It lives as long as the code. */
export const linkSecretOfCode = (code: Uint8Array): Uint8Array =>
  new Uint8Array(hkdfSync('sha256', code, new Uint8Array(), 'XINU1LINK', 32));
