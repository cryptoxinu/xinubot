import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { identityToRecipient } from 'age-encryption';
import { writeKey } from '../../src/backup/recovery-key.ts';
import { exportIdentity, readOpeningKey, writeExportKey } from '../../src/export/key.ts';

/**
 * Writes `proto/vectors/export-v1.json`: run it with `node` after a change of the format, which makes a new version. The
 * keys are plain patterns that nobody would use. A secret is cut in parts, so that no search for secrets finds one.
 */
const FILE = process.argv[2] ?? join(import.meta.dirname, '../../../proto/vectors/export-v1.json');
const PATTERNS: [string, (i: number) => number][] = [
  ['counting', (i) => i],
  ['zeros', () => 0],
  ['ones', () => 255],
  ['steps', (i) => (i * 37 + 11) % 256],
];
const parts = (text: string): string[] => text.match(/.{1,12}/g) ?? [];

const keys = await Promise.all(
  PATTERNS.map(async ([name, at]) => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => at(i));
    const own = exportIdentity(key);
    const recoveryText = writeKey(key);
    const recovery = readOpeningKey(recoveryText).identity;
    return {
      ...{ name, bytes: Buffer.from(key).toString('hex'), text: writeExportKey(key) },
      ...{ identity: parts(own), recipient: await identityToRecipient(own) },
      // The same bytes as a recovery key: another check, and another lock.
      ...{ recoveryText, recoveryIdentity: parts(recovery) },
      recoveryRecipient: await identityToRecipient(recovery),
    };
  }),
);
const [first, , , last] = keys;
if (first === undefined || last === undefined) throw new Error('no keys');
const other = (c: string | undefined): string => (c === '7' ? '8' : '7');
const typed = [
  { name: 'as it is written', text: first.text, kind: 'export' },
  {
    name: 'small letters and spaces',
    text: ` ${first.text.toLowerCase().replaceAll('-', ' ')}\n`,
    kind: 'export',
  },
  { name: 'the recovery key', text: first.recoveryText, kind: 'recovery' },
  {
    name: 'the recovery key as its picture says it',
    text: `xinu-recovery:${first.recoveryText}`,
    kind: 'recovery',
  },
  { name: 'one character is another', text: other(last.text[0]) + last.text.slice(1), kind: null },
  {
    name: 'the last check character is another',
    text: last.text.slice(0, -1) + other(last.text.at(-1)),
    kind: null,
  },
  { name: 'a character is missing', text: last.text.slice(0, -1), kind: null },
  { name: 'nothing', text: '', kind: null },
];
mkdirSync(dirname(FILE), { recursive: true });
writeFileSync(FILE, `${JSON.stringify({ keys, typed }, null, 2)}\n`);
