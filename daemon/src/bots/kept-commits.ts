import { XinuError } from '../errors.ts';
import type { Repository } from './git/branch.ts';
import { history, moveCommit, parentsOf, readCommit, writeCommit } from './git/commits.ts';
import type { Objects } from './git/objects.ts';
import { blobAt, changedTree, movedTree, treeDiff } from './git/trees.ts';

/** What a commit made by hand changed, beside the commit of ours on which it stands. */
export interface MadeByHand {
  /** Null when it stands on none of ours. */
  base: string | null;
  changes: Map<string, { before: string | null; after: string | null }>;
}

/**
 * Compared with the newest commit of ours before it, so that a change of ours that came later is not taken for undone.
 * Null when it cannot be read.
 */
export function madeByHand(
  objects: Objects,
  commit: string,
  isOurs: (commit: string) => boolean,
): MadeByHand | null {
  try {
    let base: string | null = null;
    for (const { oid } of history(objects, commit))
      if (isOurs(oid)) {
        base = oid;
        break;
      }
    const before = base === null ? null : readCommit(objects, base).tree;
    return { base, changes: treeDiff(objects, before, readCommit(objects, commit).tree) };
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}

/** A commit that makes these changes alone on `base`, under the name of the one that they are from. */
export function keepChanges(
  r: Repository,
  name: string,
  base: string | null,
  blobs: ReadonlyMap<string, string | null>,
): void {
  r.keep(name, commitOn(r.objects, base, blobs));
}
function commitOn(objects: Objects, base: string | null, blobs: ReadonlyMap<string, string | null>): string {
  const on = base === null ? null : readCommit(objects, base);
  const tree = changedTree(objects, on?.tree ?? null, blobs);
  return writeCommit(objects, { tree, parent: base, at: on?.at ?? 0, message: 'made by hand\n' });
}
/** The same for texts that stand in no commit yet. Nothing names it so far. */
export function handCommit(
  objects: Objects,
  base: string,
  texts: ReadonlyMap<string, string | null>,
): string {
  const blobs = [...texts].map(([path, text]): [string, string | null] => [
    path,
    text === null ? null : objects.write('blob', Buffer.from(text)),
  ]);
  return commitOn(objects, base, new Map(blobs));
}

/** What a change of the history does to the message of a commit, which has the place of a file by this name. */
export const MESSAGE = 'COMMIT_EDITMSG';

/**
 * Takes what was committed by hand along into a history that is written anew, commit by commit. `newOf`: the commit there
 * that stands for one of ours. `blobFor`: the blob there with the text of this one, null when nothing of it may stay.
 */
export function carryKept(
  old: Repository,
  fresh: Repository,
  o: {
    isOurs: (commit: string) => boolean;
    newOf: (commit: string) => string | null;
    blobFor: (path: string, oid: string) => string | null;
    message: (text: string) => string;
  },
): void {
  old.keepHeads(o.isOurs);
  const moved = new Map<string, string>();
  const newOf = (oid: string): string | null => (o.isOurs(oid) ? o.newOf(oid) : (moved.get(oid) ?? null));
  const move = (oid: string): string => {
    const parents = parentsOf(old.objects, oid).flatMap((p) => newOf(p) ?? []);
    // A text that may not stay is no wish to take the file away.
    const [parent] = parents;
    const instead = (path: string): string | null =>
      parent === undefined ? null : blobAt(fresh.objects, readCommit(fresh.objects, parent).tree, path);
    const { tree: was } = readCommit(old.objects, oid);
    const tree = movedTree(
      old.objects,
      fresh.objects,
      was,
      (path, blob) => o.blobFor(path, blob) ?? instead(path),
    );
    return moveCommit(old.objects, fresh.objects, oid, { tree, parents, message: o.message });
  };
  const carry = (tip: string): string | null => {
    // Each after those before it, as a merge has two of them.
    for (const left = [tip]; left.length > 0;) {
      const oid = left.at(-1) ?? tip;
      const first = o.isOurs(oid)
        ? []
        : parentsOf(old.objects, oid).filter((p) => !o.isOurs(p) && !moved.has(p));
      if (first.length > 0) {
        left.push(...first);
        continue;
      }
      if (!o.isOurs(oid) && !moved.has(oid)) moved.set(oid, move(oid));
      left.pop();
    }
    return newOf(tip);
  };
  const [kept, done] = [fresh.kept(), fresh.done()];
  for (const [name, commit] of old.kept()) {
    const tip = kept.has(name) ? null : carry(commit);
    if (tip !== null) fresh.keep(name, tip);
  }
  for (const [name, commit] of old.done()) {
    const tip = done.has(name) ? null : carry(commit);
    if (tip !== null) fresh.keepDone(name, tip);
  }
}
