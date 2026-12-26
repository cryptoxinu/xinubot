import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';
import { BRANCH, Repository } from './git/branch.ts';
import { parentsOf, readCommit } from './git/commits.ts';
import { type GitObject, OID, type Objects, damaged, flushFolder } from './git/objects.ts';
import { readPack, writePack } from './git/pack-file.ts';
import { LINK, readTree, treeDiff } from './git/trees.ts';
import { showOnDisk } from './home-disk.ts';
import { WorkFiles } from './work-files.ts';

/**
 * Everything that a commit reaches and that is not in `told`: commits, folders and files, each object once. `told` has
 * all of it at the end, and nothing of it when an object is missing or damaged.
 */
export async function* reachable(
  objects: Objects,
  commit: string,
  told = new Set<string>(),
): AsyncGenerator<GitObject & { oid: string }> {
  const own = new Set<string>();
  const isNew = (oid: string): boolean => !told.has(oid) && !own.has(oid) && own.add(oid).has(oid);
  function* below(oid: string): Generator<GitObject & { oid: string }> {
    if (!isNew(oid)) return;
    const found = objects.read(oid);
    yield { oid, ...found };
    if (found.type !== 'tree') return;
    // A repository of its own inside this one is named by a commit that lies there.
    for (const { mode, oid: at } of readTree(objects, oid).values()) if (mode !== LINK) yield* below(at);
  }
  for (const left = [commit]; left.length > 0;) {
    const oid = left.pop() ?? commit;
    if (!isNew(oid)) continue;
    yield { oid, ...objects.read(oid) };
    yield* below(readCommit(objects, oid).tree);
    left.push(...parentsOf(objects, oid));
    await Promise.resolve();
  }
  for (const oid of own) told.add(oid);
}

const HEAD = '# v2 git bundle\n';

/**
 * The history of `home/` up to a commit, and what the owner made by hand beside it under its names, as a bundle that git
 * reads too. What git itself cannot read any more of the owner's is left out, so that it ends no backup.
 */
export async function bundleOf(
  home: Repository,
  commit: string,
  byHand: ReadonlyMap<string, string> = home.byHand(),
): Promise<Uint8Array> {
  const { objects } = home;
  if (!objects.has(commit)) throw new XinuError('not_found', 'there is no such commit');
  const names = new Map([[BRANCH, commit]]);
  async function* all(): AsyncGenerator<GitObject> {
    const told = new Set<string>();
    yield* reachable(objects, commit, told);
    for (const [ref, at] of byHand) {
      try {
        yield* reachable(objects, at, told);
        names.set(ref, at);
      } catch (e) {
        if (!(e instanceof XinuError)) throw e;
      }
    }
  }
  const pack = await writePack(all());
  const rows = [...names].map(([ref, oid]) => `${oid} ${ref}\n`);
  return Buffer.concat([Buffer.from(`${HEAD}${rows.join('')}\n`, 'latin1'), pack]);
}

/** The names and the pack of a bundle. A pack alone, as sets had it before, has the branch and no other name. */
function readBundle(bytes: Uint8Array, commit: string): { names: Map<string, string>; pack: Uint8Array } {
  const all = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (all.toString('latin1', 0, HEAD.length) !== HEAD) return { names: new Map(), pack: all };
  const end = all.indexOf('\n\n', HEAD.length - 1);
  if (end < 0) throw damaged('the pack');
  const names = new Map<string, string>();
  for (const row of all.toString('latin1', HEAD.length, end).split('\n')) {
    const [oid = '', ref = ''] = row.split(' ');
    if (!OID.test(oid) || ref === '') throw damaged('the pack');
    names.set(ref, oid);
  }
  if (names.get(BRANCH) !== commit) throw damaged('the pack');
  names.delete(BRANCH);
  return { names, pack: all.subarray(end + 2) };
}

/** Beside `.git` until it is whole. */
const COMING = '.git.coming';

/**
 * Puts the history of a backup into an empty `home/`, before any port exists (R-101, step 3). What is there already with
 * this commit is left alone, so that a second call changes nothing.
 */
export async function importInto(dir: string, bundle: Uint8Array, commit: string): Promise<void> {
  const place = join(dir, '.git');
  if (existsSync(place)) {
    if (new Repository(place).objects.has(commit)) return;
    throw new XinuError('conflict', 'home/ holds another history');
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(join(dir, COMING), { recursive: true, force: true });
  const coming = new Repository(join(dir, COMING)).make();
  const { names, pack } = readBundle(bundle, commit);
  for await (const { type, body } of readPack(pack)) coming.objects.write(type, body);
  // Reads every object that these commits need, and so finds one that is missing or damaged.
  const told = new Set<string>();
  for (const at of [commit, ...names.values()])
    for await (const { oid } of reachable(coming.objects, at, told)) void oid;
  const { tree } = readCommit(coming.objects, commit);
  showOnDisk(new WorkFiles(dir), treeDiff(coming.objects, null, tree), (o) => coming.objects.body(o, 'blob'));
  coming.moveTo(commit, tree, () => true);
  for (const [ref, at] of names) coming.takeByHand(ref, at);
  renameSync(join(dir, COMING), place);
  flushFolder(dir);
}
