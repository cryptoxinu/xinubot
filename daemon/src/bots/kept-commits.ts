import { XinuError } from '../errors.ts';
import { byHand } from './git/beside.ts';
import type { Repository } from './git/branch.ts';
import { history, moveCommit, readCommit, writeCommit } from './git/commits.ts';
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
  const { objects } = r;
  const on = base === null ? null : readCommit(objects, base);
  const tree = changedTree(objects, on?.tree ?? null, blobs);
  r.keep(name, writeCommit(objects, { tree, parent: base, at: on?.at ?? 0, message: 'made by hand\n' }));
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
  const there = fresh.kept();
  const moved = new Map<string, string>();
  for (const [name, commit] of old.kept()) {
    if (there.has(name)) continue;
    let tip: string | null = null;
    for (const oid of [...byHand(old.objects, commit, o.isOurs)].reverse()) {
      const { tree, parent: from } = readCommit(old.objects, oid);
      const parent = from === null ? null : (moved.get(from) ?? o.newOf(from));
      // A text that may not stay is no wish to take the file away.
      const instead = (path: string): string | null =>
        parent === null ? null : blobAt(fresh.objects, readCommit(fresh.objects, parent).tree, path);
      const made = movedTree(
        old.objects,
        fresh.objects,
        tree,
        (path, blob) => o.blobFor(path, blob) ?? instead(path),
      );
      tip = moveCommit(old.objects, fresh.objects, oid, { tree: made, parent, message: o.message });
      moved.set(oid, tip);
    }
    if (tip !== null) fresh.keep(name, tip);
  }
}
