import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';
import { Repository } from './git/branch.ts';
import { history, readCommit } from './git/commits.ts';
import { type GitObject, type Objects, flushFolder } from './git/objects.ts';
import { readPack, writePack } from './git/pack-file.ts';
import { readTree, treeDiff } from './git/trees.ts';
import { showOnDisk } from './home-disk.ts';
import { WorkFiles } from './work-files.ts';

/** Everything that a commit reaches, each object once: commits, folders and files. */
export async function* reachable(
  objects: Objects,
  commit: string,
): AsyncGenerator<GitObject & { oid: string }> {
  const told = new Set<string>();
  function* below(oid: string): Generator<GitObject & { oid: string }> {
    if (told.has(oid)) return;
    told.add(oid);
    const found = objects.read(oid);
    yield { oid, ...found };
    if (found.type === 'tree') for (const e of readTree(objects, oid).values()) yield* below(e.oid);
  }
  for (const { oid, tree } of history(objects, commit)) {
    yield { oid, ...objects.read(oid) };
    yield* below(tree);
    await Promise.resolve();
  }
}

export async function packOf(objects: Objects, commit: string): Promise<Uint8Array> {
  if (!objects.has(commit)) throw new XinuError('not_found', 'there is no such commit');
  const all: GitObject[] = [];
  for await (const { type, body } of reachable(objects, commit)) all.push({ type, body });
  return writePack(all);
}

/** Beside `.git` until it is whole. */
const COMING = '.git.coming';

/**
 * Puts the history of a backup into an empty `home/`, before any port exists (R-101, step 3). What is there already with
 * this commit is left alone, so that a second call changes nothing.
 */
export async function importInto(dir: string, pack: Uint8Array, commit: string): Promise<void> {
  const place = join(dir, '.git');
  if (existsSync(place)) {
    if (new Repository(place).objects.has(commit)) return;
    throw new XinuError('conflict', 'home/ holds another history');
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(join(dir, COMING), { recursive: true, force: true });
  const coming = new Repository(join(dir, COMING)).make();
  for await (const { type, body } of readPack(pack)) coming.objects.write(type, body);
  // Reads every object that the commit needs, and so finds one that is missing or damaged.
  for await (const { oid } of reachable(coming.objects, commit)) void oid;
  const { tree } = readCommit(coming.objects, commit);
  showOnDisk(new WorkFiles(dir), treeDiff(coming.objects, null, tree), (o) => coming.objects.body(o, 'blob'));
  coming.moveTo(commit, tree, () => true);
  renameSync(join(dir, COMING), place);
  flushFolder(dir);
}
