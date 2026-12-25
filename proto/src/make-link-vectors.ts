import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkKeyOf, linkSecretOfCode } from './keys.ts';

/** One case of `proto/vectors/link-v1.json`: the link key that a pairing code gives (R-352, point 3). */
export interface LinkVector {
  name: string;
  /** The bytes of the code as base64url, as the QR code has them. */
  code: string;
  /** The public key, 64 hexadecimal digits. */
  linkPub: string;
}

const codes: [string, Buffer][] = [
  ['zeros', Buffer.alloc(16)],
  ['fives', Buffer.alloc(16, 5)],
  ['counted', Buffer.from(Array.from({ length: 16 }, (_, i) => i))],
  ['one bit more', Buffer.from(Array.from({ length: 16 }, (_, i) => (i === 15 ? 14 : i)))],
];
const cases = codes.map(([name, code]): LinkVector => ({
  ...{ name, code: code.toString('base64url'), linkPub: linkKeyOf(linkSecretOfCode(code)) },
}));
const lines = cases.map((c) => `  ${JSON.stringify(c)}`).join(',\n');
writeFileSync(join(import.meta.dirname, '..', 'vectors', 'link-v1.json'), `[\n${lines}\n]\n`);
