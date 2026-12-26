import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { packFolder } from '../../src/released/xkeep.ts';
import { scratchDir } from '../helpers.ts';

/** A folder with these files, packed. */
export function packed(t: TestContext, files: Record<string, string | Buffer>): Buffer {
  const dir = scratchDir(t);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return packFolder(dir);
}

/** The ways in which a word can lie in a data folder: as a text, in a row of a database, in what git has made small. */
export const waysToHold = (words: string): Record<string, string | Buffer> => ({
  'logs/a.log': `one\n${words}\n`,
  'db/b.db': Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.from(words), Buffer.from([0, 0xfe])]),
  'home/c.pack': Buffer.concat([Buffer.from('PACK\0'), gzipSync(`${words}\n`)]),
});
