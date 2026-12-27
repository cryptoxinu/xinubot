import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitIn, unpackIn } from './real-git.ts';

const objectsIn = (dir: string): string => gitIn(dir, 'cat-file', '--batch-all-objects', '--batch');

/** Every byte below a data folder, a set that was opened or the copy before an update, with what git packs unpacked. */
export function everythingIn(root: string): string {
  const all = readdirSync(root, { recursive: true, withFileTypes: true });
  const files = all.filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name)));
  const repos = all.filter((f) => f.isDirectory() && f.name === '.git').map((f) => objectsIn(f.parentPath));
  // The copy before an update holds the history as one pack, in no repository.
  const packs = files.filter((bytes) => bytes.subarray(0, 4).toString('latin1') === 'PACK').map(unpacked);
  return [...files.map((bytes) => bytes.toString('latin1')), ...repos, ...packs].join('\n');
}

function unpacked(pack: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'xd-pack-'));
  try {
    gitIn(dir, 'init', '-q');
    unpackIn(dir, pack);
    return objectsIn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
