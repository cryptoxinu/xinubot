import {
  type KeyObject,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';

export function lock(key: Buffer, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url');
}
export function unlock(key: Buffer, text: string): string {
  const all = Buffer.from(text, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, all.subarray(0, 12));
  d.setAuthTag(all.subarray(-16));
  return Buffer.concat([d.update(all.subarray(12, -16)), d.final()]).toString('utf8');
}

const pointOf = (key: KeyObject): string => {
  const { x = '', y = '' } = key.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString(
    'base64url',
  );
};
function keyOf(pub: string): KeyObject {
  const point = Buffer.from(pub, 'base64url');
  const [x, y] = [point.subarray(1, 33), point.subarray(33)].map((b) => b.toString('base64url'));
  return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: x ?? '', y: y ?? '' }, format: 'jwk' });
}
const shared = (privateKey: KeyObject, publicKey: KeyObject): Buffer =>
  createHash('sha256').update(diffieHellman({ privateKey, publicKey })).digest();

/** Seals text for whoever has the private half: `<a key of its own>.<sealed>`, in the form and the way of the real one. */
export function sealFor(pub: string, text: string): string {
  const own = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return `${pointOf(own.publicKey)}.${lock(shared(own.privateKey, keyOf(pub)), text)}`;
}

/** A key pair of P-256 that a test holds in the place of a secure chip. */
export class PairOfKeys {
  readonly #private: KeyObject;
  readonly pub: string;

  constructor(privateKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey) {
    this.#private = privateKey;
    this.pub = pointOf(createPublicKey(privateKey));
  }

  /** The private half as text, which only what is sealed may hold. */
  get secret(): string {
    return this.#private.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
  }
  static of(secret: string): PairOfKeys {
    return new PairOfKeys(
      createPrivateKey({ key: Buffer.from(secret, 'base64url'), format: 'der', type: 'pkcs8' }),
    );
  }

  /** What only who holds this key can write: that its holder let this one in. */
  proof(recipient: string, vaultPub: string): string {
    return createHmac('sha256', this.secret).update(`${recipient}\n${vaultPub}`).digest('base64url');
  }
  /** Lets a device into the vault, or the paper key. */
  letIn(
    recipient: string,
    vaultPub: string,
  ): { deviceId: string; vaultPub: string; wrap: string; proof: string } {
    const wrap = sealFor(vaultPub, this.secret);
    return { deviceId: recipient, vaultPub, wrap, proof: this.proof(recipient, vaultPub) };
  }

  open(sealed: string): string {
    const [encapsulated = '', text = ''] = sealed.split('.');
    return unlock(shared(this.#private, keyOf(encapsulated)), text);
  }
}
