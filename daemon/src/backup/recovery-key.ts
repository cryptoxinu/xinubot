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
export const CHECK_LABEL = 'xinu-backup/check/v1';
const AGE_INFO = 'xinu-backup/age/v1';
const MAC_INFO = 'xinu-backup/mac/v1';
/** The second lock of an export (R-532). */
export const EXPORT_INFO = 'xinu-export/recovery/v1';
/** Before the text in the picture of the key, so that no camera offers to search the web for it. */
const CODE = /^xinu-recovery:/i;

/** The Keychain item `backup.key`. */
export interface KeyBundle {
  /** An X25519 secret in the form of the program `age`: `AGE-SECRET-KEY-1...`. */
  ageIdentity: string;
  /** 32 bytes, base64url. */
  macKey: string;
  /** The first 16 hex characters of the SHA-256 of the recipient `age1...`. */
  fingerprint: string;
  /**
   * The public half of the second lock of an export (R-532), `age1...`. Its secret half is on the owner's paper alone.
   * A bundle that was made before the export has none.
   */
  exportPub?: string;
}

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', `This is not the recovery key: ${why}.`, { reason: 'wrong_key' });
};

const checkOf = (key: Uint8Array, label: string): string =>
  base32crockford.encode(createHash('sha256').update(label).update(key).digest()).slice(0, CHECK_CHARACTERS);

/** 14 groups of four: 52 characters of the key and 4 that show a typing error. `label`: of another kind of key. */
export function writeKey(key: Uint8Array, label = CHECK_LABEL): string {
  if (key.length !== KEY_BYTES) wrong(`it has ${key.length} bytes`);
  const text = base32crockford.encode(key) + checkOf(key, label);
  return (text.match(new RegExp(`.{${GROUP}}`, 'g')) ?? []).join('-');
}

/** Takes the key as somebody types it: in any case, with any spaces and dashes, and with O for 0 and I or L for 1. */
export const readKey = (typed: string): Uint8Array => readKeyOf(typed, [CHECK_LABEL]).key;

/** The same for a key of one of several kinds: its check says of which. */
export function readKeyOf(typed: string, labels: readonly string[]): { key: Uint8Array; label: string } {
  const text = typed
    .trim()
    .replace(CODE, '')
    .replaceAll(/[\s-]/g, '')
    .toUpperCase()
    .replaceAll('O', '0')
    .replaceAll(/[IL]/g, '1');
  if (text.length !== KEY_CHARACTERS + CHECK_CHARACTERS) wrong('it has the wrong length');
  let key: Uint8Array;
  try {
    key = base32crockford.decode(text.slice(0, KEY_CHARACTERS));
  } catch {
    return wrong('a character is wrong');
  }
  const label = labels.find((l) => checkOf(key, l) === text.slice(KEY_CHARACTERS));
  if (label === undefined) return wrong('a character is wrong');
  return { key, label };
}

const derive = (key: Uint8Array, info: string): Uint8Array =>
  new Uint8Array(hkdfSync('sha256', key, new Uint8Array(0), info, KEY_BYTES));
/** An X25519 secret that follows from a key under a label, in the form of the program `age`. */
export const ageIdentityOf = (key: Uint8Array, info: string): string => ageSecret(derive(key, info));

export async function deriveBundle(key: Uint8Array): Promise<KeyBundle> {
  if (key.length !== KEY_BYTES) wrong(`it has ${key.length} bytes`);
  const ageIdentity = ageIdentityOf(key, AGE_INFO);
  return {
    ageIdentity,
    macKey: Buffer.from(derive(key, MAC_INFO)).toString('base64url'),
    fingerprint: fingerprintOf(await identityToRecipient(ageIdentity)),
    exportPub: await identityToRecipient(ageIdentityOf(key, EXPORT_INFO)),
  };
}
const ageSecret = (secret: Uint8Array): string =>
  bech32.encodeFromBytes('AGE-SECRET-KEY-', secret).toUpperCase();

export const fingerprintOf = (recipient: string): string =>
  createHash('sha256').update(recipient).digest('hex').slice(0, 16);

const IDENTITY = /^AGE-SECRET-KEY-1[0-9A-Z]{58}$/;
const MAC_KEY = /^[A-Za-z0-9_-]{43}$/;
export const RECIPIENT = /^age1[0-9a-z]{58}$/;

const damaged = (): never => {
  // Without the text, which is a secret.
  throw new XinuError('tool_failed', 'the backup key in the Keychain cannot be read', {
    reason: 'key_damaged',
  });
};

/** Reads `backup.key`. A bundle whose parts do not belong together would seal what the paper key cannot open. */
export async function parseBundle(text: string): Promise<KeyBundle> {
  try {
    const { ageIdentity, macKey, fingerprint, exportPub } = JSON.parse(text) as Record<
      keyof KeyBundle,
      unknown
    >;
    if (typeof ageIdentity !== 'string' || !IDENTITY.test(ageIdentity)) return damaged();
    if (typeof macKey !== 'string' || !MAC_KEY.test(macKey)) return damaged();
    if (fingerprintOf(await identityToRecipient(ageIdentity)) !== fingerprint) return damaged();
    if (exportPub === undefined) return { ageIdentity, macKey, fingerprint };
    if (typeof exportPub !== 'string' || !RECIPIENT.test(exportPub)) return damaged();
    return { ageIdentity, macKey, fingerprint, exportPub };
  } catch {
    return damaged();
  }
}
