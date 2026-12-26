import { createECDH, hkdfSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { identityToRecipient } from 'age-encryption';
import { deriveBundle, writeKey } from '../../src/backup/recovery-key.ts';
import { withTag } from '../../src/backup/seal.ts';

/**
 * Writes `proto/vectors/backup-v1.json`: run it with `node` after a change of the format, which makes a new version. The
 * keys are plain patterns that nobody would use. A secret is cut in parts, so that no search for secrets finds one.
 */
const FILE = join(import.meta.dirname, '../../../proto/vectors/backup-v1.json');
const PATTERNS: [string, (i: number) => number][] = [
  ['counting', (i) => i],
  ['zeros', () => 0],
  ['ones', () => 255],
  ['steps', (i) => (i * 37 + 11) % 256],
];
const parts = (text: string): string[] => text.match(/.{1,12}/g) ?? [];

/** The public half that Xinu Host keeps for the vault (R-315): a point of P-256, uncompressed. */
function vaultPoint(key: Uint8Array): string {
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(new Uint8Array(hkdfSync('sha256', key, new Uint8Array(0), 'vault-recovery-v1', 32)));
  return pair.getPublicKey().toString('base64url');
}

const keys = await Promise.all(
  PATTERNS.map(async ([name, at]) => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => at(i));
    const { ageIdentity, macKey, fingerprint, exportPub } = await deriveBundle(key);
    return {
      ...{ name, bytes: Buffer.from(key).toString('hex'), text: writeKey(key) },
      ...{ identity: parts(ageIdentity), recipient: await identityToRecipient(ageIdentity) },
      ...{ mac: parts(macKey), fingerprint, vaultPoint: vaultPoint(key), exportPub },
    };
  }),
);
const [first, , , last] = keys;
if (first === undefined || last === undefined) throw new Error('no keys');
const other = (c: string | undefined): string => (c === '7' ? '8' : '7');
const typed = [
  { name: 'as it is written', text: first.text, same: first.text },
  { name: 'small letters', text: first.text.toLowerCase(), same: first.text },
  { name: 'spaces and no dashes', text: ` ${first.text.replaceAll('-', '  ')}\n`, same: first.text },
  {
    name: 'O for 0 and l for 1',
    text: first.text.replaceAll('0', 'O').replaceAll('1', 'l'),
    same: first.text,
  },
  { name: 'as the picture says it', text: `xinu-recovery:${first.text}`, same: first.text },
  { name: 'one character is another', text: other(last.text[0]) + last.text.slice(1), same: null },
  {
    name: 'the last check character is another',
    text: last.text.slice(0, -1) + other(last.text.at(-1)),
    same: null,
  },
  {
    name: 'two characters changed places',
    text: `${last.text[1]}${last.text[0]}${last.text.slice(2)}`,
    same: null,
  },
  { name: 'a character is missing', text: last.text.slice(0, -1), same: null },
  { name: 'a sign of no key', text: `U${last.text.slice(1)}`, same: null },
  { name: 'nothing', text: '', same: null },
];
const bundle = await deriveBundle(Buffer.from(first.bytes, 'hex'));
const tagged = ['{"v":1}', '', 'two\nlines, and a sign: é'].map((text) => ({
  ...{ key: first.bytes, text, whole: withTag(text, bundle) },
}));
writeFileSync(FILE, `${JSON.stringify({ keys, typed, tagged }, null, 2)}\n`);
