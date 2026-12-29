import { type BigIntStats, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** What stands in some folders, with its state: links and empty folders too, for a name alone can say something. */
export type Standing = ReadonlyMap<string, string>;

const stateOf = (s: BigIntStats): string =>
  s.isDirectory() ? 'folder' : [s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].join(' ');

export function standingIn(folders: readonly string[]): Standing {
  const found = new Map<string, string>();
  const look = (path: string): void => {
    const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (s === undefined) return;
    found.set(path, stateOf(s));
    if (!s.isDirectory()) return;
    let names: string[] = [];
    try {
      names = readdirSync(path);
    } catch {
      // It was closed to us. What was not here before goes with its folder.
    }
    for (const name of names) look(join(path, name));
  };
  folders.forEach(look);
  return found;
}

/** Deletes whatever is new or changed there since `before`, and answers how much that was, never what it was called. */
export function removeMade(folders: readonly string[], before: Standing): { files: number; bytes: number } {
  const made = [...standingIn(folders)].filter(([path, state]) => before.get(path) !== state);
  let [files, bytes] = [0, 0];
  for (const [path, state] of made) {
    if (state !== 'folder') {
      files += 1;
      bytes += lstatSync(path, { throwIfNoEntry: false })?.size ?? 0;
    }
    rmSync(path, { recursive: true, force: true });
  }
  return { files, bytes };
}
