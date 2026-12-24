import { existsSync, renameSync, rmSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { Repository } from './git/branch.ts';
import { type Commit, history, readCommit, writeCommit } from './git/commits.ts';
import { flushFolder } from './git/objects.ts';
import { changedTree, filesUnder, treeDiff } from './git/trees.ts';
import { showOnDisk } from './home-disk.ts';
import { appliedOf, headOf, setMeta, swapOf } from './home-log.ts';
import type { EditVersion, Rewritten } from './home-repo.ts';
import { carryKept } from './kept-commits.ts';
import { reachable } from './transfer.ts';
import type { WorkFiles } from './work-files.ts';

/** The new history beside the old one, and the old one once it has made room. */
const NEW = '.git.new';
const OLD = '.git.old';

/**
 * Writes the history again with every version of every file passed through `edit`, into a repository of its own, and puts
 * it in force in one transaction. Then it takes the place of the old one, at once or, after a crash, at the next start.
 * A change that is committed meanwhile is taken along.
 */
export async function rewrite(o: {
  store: Store;
  root: string;
  work: WorkFiles;
  old: Repository;
  edit: EditVersion;
  also: ((t: Tx, r: Rewritten) => void) | undefined;
  clock: Clock;
}): Promise<Rewritten> {
  const { store, root, old, edit } = o;
  rmSync(join(root, NEW), { recursive: true, force: true });
  const fresh = new Repository(join(root, NEW)).make();
  const commits = new Map<string, string>();
  const blobs = new Map<string, string | null>();
  const removed = new Set<string>();
  const blobFor = (path: string, oid: string): string | null => {
    const key = `${oid} ${path}`;
    const known = blobs.get(key);
    if (known !== undefined) return known;
    const body = old.objects.body(oid, 'blob');
    const text = body.toString('utf8');
    const edited = edit(path, oid, text);
    if (edited !== text) removed.add(oid);
    const made =
      edited === null ? null : fresh.objects.write('blob', edited === text ? body : Buffer.from(edited));
    blobs.set(key, made);
    return made;
  };
  const step = (oid: string, c: Commit): void => {
    const [parent, before] =
      c.parent === null
        ? [null, null]
        : [commits.get(c.parent) ?? null, readCommit(old.objects, c.parent).tree];
    const base = parent === null ? null : readCommit(fresh.objects, parent).tree;
    const changes = [...treeDiff(old.objects, before, c.tree)].map(
      ([path, { after }]) => [path, after === null ? null : blobFor(path, after)] as const,
    );
    const tree =
      changes.length === 0 && base !== null ? base : changedTree(fresh.objects, base, new Map(changes));
    commits.set(oid, writeCommit(fresh.objects, { ...c, tree, parent }));
  };
  const open = (): (Commit & { oid: string })[] => {
    const head = store.readTx(headOf);
    const left: (Commit & { oid: string })[] = [];
    if (head !== null)
      for (const c of history(old.objects, head)) {
        if (commits.has(c.oid)) break;
        left.push(c);
      }
    return left.reverse();
  };
  for (let left = open(); left.length > 0; left = open()) {
    for (const c of left) {
      step(c.oid, c);
      // Waits for the disk, and so lets everything else have its turn.
      await stat(root);
    }
  }
  const last = [...commits.values()].at(-1);
  if (last === undefined) throw new XinuError('not_found', 'home/ has no history yet');
  // Reads every object back, and so finds one that is missing or damaged.
  for await (const { oid } of reachable(fresh.objects, last)) void oid;
  // From here on without a pause. What was committed while the check ran is added first.
  for (const c of open()) step(c.oid, c);
  const head = [...commits.values()].at(-1) ?? last;
  carryKept(old, fresh, {
    isOurs: (oid) => commits.has(oid),
    newOf: (oid) => commits.get(oid) ?? null,
    blobFor,
  });
  FAULT: fault('rewrite_objects');
  const result: Rewritten = {
    map: [...commits].filter(([a, b]) => a !== b).map(([oldCommit, newCommit]) => ({ oldCommit, newCommit })),
    removedBlobs: [...removed].filter((oid) => !fresh.objects.has(oid)),
  };
  store.tx((t) => {
    const now = o.clock.now();
    setMeta(t, 'home_commit', head, now);
    setMeta(t, 'home_swap', head, now);
    const rename = t.prepare('UPDATE home_changes SET commit_id = ? WHERE commit_id = ?');
    for (const { oldCommit, newCommit } of result.map) rename.run([newCommit, oldCommit]);
    o.also?.(t, result);
    FAULT: fault('rewrite_recorded');
  });
  FAULT: fault('rewrite_committed');
  finishSwap(store, root, o.work, o.clock.now());
  return result;
}

/** Ends a change of histories that the database has decided, from whichever step it had reached. */
export function finishSwap(store: Store, root: string, work: WorkFiles, now: number): void {
  const [place, coming, away] = [join(root, '.git'), join(root, NEW), join(root, OLD)];
  const { swap, applied } = store.readTx((r) => ({ swap: swapOf(r), applied: appliedOf(r) }));
  if (swap === null) {
    // Nothing was decided, so what lies here is a history that never came into force.
    rmSync(coming, { recursive: true, force: true });
    return;
  }
  if (existsSync(coming)) {
    const fresh = new Repository(coming);
    if (existsSync(place)) {
      const before = new Repository(place);
      const old = filesAt(before, applied);
      const now = filesAt(fresh, swap);
      const changes = [...new Set([...old.keys(), ...now.keys()])].map(
        (path) => [path, { before: old.get(path) ?? null, after: now.get(path) ?? null }] as const,
      );
      showOnDisk(work, new Map(changes), (oid) => fresh.objects.body(oid, 'blob'));
      FAULT: fault('rewrite_files');
      // What was committed by hand since the new history was written, and nothing more comes after it.
      before.close();
      const same = applied === null ? new Map<string, string>() : pairs(before, applied, fresh, swap);
      carryKept(before, fresh, {
        isOurs: (oid) => same.has(oid),
        newOf: (oid) => same.get(oid) ?? null,
        blobFor: (_, oid) => fresh.objects.write('blob', before.objects.body(oid, 'blob')),
      });
      renameSync(place, away);
      flushFolder(root);
      FAULT: fault('rewrite_old_away');
    }
    fresh.moveTo(swap, readCommit(fresh.objects, swap).tree, () => true);
    renameSync(coming, place);
    flushFolder(root);
    FAULT: fault('rewrite_new_in');
  }
  rmSync(away, { recursive: true, force: true });
  work.forgetUntouched();
  flushFolder(root);
  FAULT: fault('rewrite_old_gone');
  store.tx((t) => {
    setMeta(t, 'home_applied', swap, now);
    setMeta(t, 'home_swap', null, now);
  });
}

/** Each commit of the old history with the one that stands for it: both have the same number, counted from the first. */
function pairs(old: Repository, applied: string, fresh: Repository, head: string): Map<string, string> {
  const ids = (r: Repository, from: string): string[] =>
    [...history(r.objects, from)].map((c) => c.oid).reverse();
  const now = ids(fresh, head);
  return new Map(ids(old, applied).flatMap((oid, i) => (now[i] === undefined ? [] : [[oid, now[i]]])));
}

const filesAt = (r: Repository, commit: string | null): Map<string, string> =>
  commit === null ? new Map<string, string>() : filesUnder(r.objects, readCommit(r.objects, commit).tree);
