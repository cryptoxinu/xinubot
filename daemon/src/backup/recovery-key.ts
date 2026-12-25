import { createHash, hkdfSync } from 'node:crypto';
import { base32crockford, bech32 } from '@scure/base';
import { identityToRecipient } from 'age-encryption';
import { XinuError } from '../errors.ts';

/**
 * The recovery key and what follows from it. Xinu Host makes the key and shows it once; the daemon only ever holds the
 * bundle. The same code stands in Swift, and `proto/vectors/backup-v1.json` keeps the two alike.
 */
const KEY_BYTES = 32;
const KEY_CHARACTERS = 52;
const CHECK_CHARACTERS = 4;
const GROUP = 4;
const CHECK_LABEL = 'xinu-backup/check/v1';
const AGE_INFO = 'xinu-backup/age/v1';
const MAC_INFO = 'xinu-backup/mac/v1';

/** The Keychain item `backup.key`. */
export interface KeyBundle {
  /** An X25519 secret in the form of the program `age`: `AGE-SECRET-KEY-1...`. */
  ageIdentity: string;
  /** 32 bytes, base64url. */
  macKey: string;
  /** The first 16 hex characters of the SHA-256 of the recipient `age1...`. */
  fingerprint: string;
}

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', `This is not the recovery key: ${why}.`, { reason: 'wrong_key' });
};

const checkOf = (key: Uint8Array): string =>
  base32crockford
    .encode(createHash('sha256').update(CHECK_LABEL).update(key).digest())
    .slice(0, CHECK_CHARACTERS);

/** 14 groups of four: 52 characters of the key and 4 that show a typing error. */
export function writeKey(key: Uint8Array): string {
  if (key.length !== KEY_BYTES) wrong(`it has ${key.length} bytes`);
  const text = base32crockford.encode(key) + checkOf(key);
  return (text.match(new RegExp(`.{${GROUP}}`, 'g')) ?? []).join('-');
}

/** Takes the key as somebody types it: in any case, with any spaces and dashes, and with O for 0 and I or L for 1. */
export function readKey(typed: string): Uint8Array {
  const text = typed.replaceAll(/[\s-]/g, '').toUpperCase().replaceAll('O', '0').replaceAll(/[IL]/g, '1');
  if (text.length !== KEY_CHARACTERS + CHECK_CHARACTERS) wrong('it has the wrong length');
  let key: Uint8Array;
  try {
    key = base32crockford.decode(text.slice(0, KEY_CHARACTERS));
  } catch {
    return wrong('a character is wrong');
  }
  if (checkOf(key) !== text.slice(KEY_CHARACTERS)) wrong('a character is wrong');
  return key;
}

const derive = (key: Uint8Array, info: string): Uint8Array =>
  new Uint8Array(hkdfSync('sha256', key, new Uint8Array(0), info, KEY_BYTES));

export async function deriveBundle(key: Uint8Array): Promise<KeyBundle> {
  if (key.length !== KEY_BYTES) wrong(`it has ${key.length} bytes`);
  const ageIdentity = bech32.encodeFromBytes('AGE-SECRET-KEY-', derive(key, AGE_INFO)).toUpperCase();
  return {
    ageIdentity,
    macKey: Buffer.from(derive(key, MAC_INFO)).toString('base64url'),
    fingerprint: fingerprintOf(await identityToRecipient(ageIdentity)),
  };
}

export const fingerprintOf = (recipient: string): string =>
  createHash('sha256').update(recipient).digest('hex').slice(0, 16);

const IDENTITY = /^AGE-SECRET-KEY-1[0-9A-Z]{58}$/;
const MAC_KEY = /^[A-Za-z0-9_-]{43}$/;

const damaged = (): never => {
  // Without the text, which is a secret.
  throw new XinuError('tool_failed', 'the backup key in the Keychain cannot be read', {
    reason: 'key_damaged',
  });
};

/** Reads `backup.key`. A bundle whose parts do not belong together would seal what the paper key cannot open. */
export async function parseBundle(text: string): Promise<KeyBundle> {
  try {
    const { ageIdentity, macKey, fingerprint } = JSON.parse(text) as Record<keyof KeyBundle, unknown>;
    if (typeof ageIdentity !== 'string' || !IDENTITY.test(ageIdentity)) return damaged();
    if (typeof macKey !== 'string' || !MAC_KEY.test(macKey)) return damaged();
    if (fingerprintOf(await identityToRecipient(ageIdentity)) !== fingerprint) return damaged();
    return { ageIdentity, macKey, fingerprint };
  } catch {
    return damaged();
  }
}
