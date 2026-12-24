import { XinuError } from '../errors.ts';
import type { Repository } from './git/branch.ts';
import { history, readCommit, writeCommit } from './git/commits.ts';
import type { Objects } from './git/objects.ts';
import { changedTree, treeDiff } from './git/trees.ts';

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
  const { objects } = r;
  const on = base === null ? null : readCommit(objects, base);
  const tree = changedTree(objects, on?.tree ?? null, blobs);
  r.keep(name, writeCommit(objects, { tree, parent: base, at: on?.at ?? 0, message: 'made by hand\n' }));
}

/**
 * Takes what was committed by hand along into a history that is written anew. `newOf`: the commit there that stands for
 * one of ours. `blobFor`: the blob there with the text of this one, null when nothing of it may stay.
 */
export function carryKept(
  old: Repository,
  fresh: Repository,
  o: {
    isOurs: (commit: string) => boolean;
    newOf: (commit: string) => string | null;
    blobFor: (path: string, oid: string) => string | null;
  },
): void {
  old.keepHeads(o.isOurs);
  const there = fresh.kept();
  for (const [name, commit] of old.kept()) {
    const found = there.has(name) ? null : madeByHand(old.objects, commit, o.isOurs);
    if (found === null) continue;
    const blobs = new Map<string, string | null>();
    for (const [path, { after }] of found.changes) {
      const blob = after === null ? null : o.blobFor(path, after);
      // A text that may not stay is no wish to take the file away.
      if (after === null || blob !== null) blobs.set(path, blob);
    }
    keepChanges(fresh, name, found.base === null ? null : o.newOf(found.base), blobs);
  }
}
