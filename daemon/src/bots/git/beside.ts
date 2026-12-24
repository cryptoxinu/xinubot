import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { Repository } from './branch.ts';
import { parentsOf, readCommit } from './commits.ts';
import { FRESH, OID, type Objects } from './objects.ts';
import { filesUnder } from './trees.ts';

/*
 * What the owner keeps in `.git` beside the one branch of ours: other branches, tags, a stash, a worktree, what is
 * staged. A new history would hold none of it, so with any of it there none is written. Commits made by hand on top of
 * ours go along.
 */

/** What git and we put here, and what goes along with a new history. Whatever else lies here is somebody's work. */
const KNOWN = new Set([
  ...[
    'HEAD',
    'HEAD.lock',
    'config',
    'description',
    'hooks',
    'info',
    'objects',
    'refs',
    'packed-refs',
    'index',
  ],
  // Read below.
  ...['ORIG_HEAD', 'COMMIT_EDITMSG', '.DS_Store'],
]);

/** The commits from here down to ours, the newest first. */
export function* byHand(
  objects: Objects,
  tip: string,
  isOurs: (commit: string) => boolean,
): Generator<string> {
  const seen = new Set<string>();
  for (const left = [tip]; left.length > 0;) {
    const oid = left.pop() ?? '';
    if (seen.has(oid) || isOurs(oid)) continue;
    seen.add(oid);
    yield oid;
    left.push(...parentsOf(objects, oid).reverse());
  }
}

/** The first commit made by hand that no new history could hold, as git has lost something of it, or it is too large. */
export function unreadable(r: Repository, isOurs: (commit: string) => boolean): string | null {
  const seen = new Set<string>();
  for (const tip of [...r.heads(), ...r.kept().values(), ...r.done().values()]) {
    let at = tip;
    try {
      for (const oid of byHand(r.objects, tip, (c) => seen.has(c) || isOurs(c))) {
        at = oid;
        for (const blob of filesUnder(r.objects, readCommit(r.objects, oid).tree).values()) {
          if (!seen.has(blob)) r.objects.body(blob, 'blob');
          seen.add(blob);
        }
        seen.add(oid);
      }
    } catch (e) {
      if (e instanceof XinuError) return at;
      throw e;
    }
  }
  return null;
}

/** `onDisk`: the blob that a file of `home/` has now. When something cannot be read, the answer is yes. */
export function hasMore(
  r: Repository,
  o: {
    isOurs: (commit: string) => boolean;
    onDisk: (path: string) => string | null;
    ours: readonly string[];
  },
): boolean {
  try {
    if (r.others().size > 0 || !hasOnlyKnown(r.dir) || unreadable(r, o.isOurs) !== null) return true;
    const files = new Map<string, Set<string>>();
    const add = (tree: string): void => {
      for (const [path, oid] of filesUnder(r.objects, tree))
        files.set(path, (files.get(path) ?? new Set<string>()).add(oid));
    };
    const mine = new Set<string>();
    for (const tip of [...r.heads(), ...r.kept().values(), ...r.done().values()])
      for (const oid of byHand(r.objects, tip, (c) => mine.has(c) || o.isOurs(c))) {
        mine.add(oid);
        add(readCommit(r.objects, oid).tree);
      }
    const before = r.before();
    if (before !== null && !mine.has(before) && !o.isOurs(before)) return true;
    for (const commit of o.ours) add(readCommit(r.objects, commit).tree);
    return staged(r.dir).some(
      ({ path, oid }) => files.get(path)?.has(oid) !== true && o.onDisk(path) !== oid,
    );
  } catch {
    return true;
  }
}

function hasOnlyKnown(dir: string): boolean {
  const holds = (path: string): boolean => {
    const at = lstatSync(path, { throwIfNoEntry: false });
    if (at === undefined) return false;
    return at.isDirectory() ? readdirSync(path).some((name) => holds(join(path, name))) : at.size > 0;
  };
  return (
    readdirSync(dir).every((name) => KNOWN.has(name) || name.startsWith(FRESH) || !holds(join(dir, name))) &&
    // Objects that lie in another repository.
    !holds(join(dir, 'objects', 'info', 'alternates'))
  );
}

const ROW = 62;
const LONG_ROW = 0x4000;
/** The files that stand in the index. Throws for a form of it that we do not know. */
export function staged(dir: string): { path: string; oid: string }[] {
  const path = join(dir, 'index');
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) return [];
  const all = readFileSync(path);
  const version = all.length < 12 || all.toString('latin1', 0, 4) !== 'DIRC' ? 0 : all.readUInt32BE(4);
  if (version !== 2 && version !== 3) throw new Error('an index of another form');
  const rows: { path: string; oid: string }[] = [];
  let at = 12;
  for (let left = all.readUInt32BE(8); left > 0; left--) {
    const name = at + ROW + (all.readUInt16BE(at + 60) & LONG_ROW ? 2 : 0);
    const end = all.indexOf(0, name);
    const oid = all.toString('hex', at + 40, at + 60);
    if (end < 0 || !OID.test(oid)) throw new Error('a damaged index');
    // A repository inside this one stands there with a commit of its own.
    if (all.readUInt32BE(at + 24) !== 0o160000) rows.push({ path: all.toString('utf8', name, end), oid });
    at += (Math.floor((end - at) / 8) + 1) * 8;
  }
  return rows;
}
