import { existsSync, renameSync, rmSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { hasMore, unreadable } from './git/beside.ts';
import { Repository } from './git/branch.ts';
import { type Commit, history, readCommit, writeCommit } from './git/commits.ts';
import { flushFolder } from './git/objects.ts';
import { changedTree, filesUnder, treeDiff } from './git/trees.ts';
import { showOnDisk } from './home-disk.ts';
import { appliedOf, findChange, headOf, setMeta, swapOf } from './home-log.ts';
import type { EditVersion, Rewritten } from './home-repo.ts';
import { MESSAGE, carryKept } from './kept-commits.ts';
import { reachable } from './transfer.ts';
import type { WorkFiles } from './work-files.ts';

/** The new history beside the old one, and the old one once it has made room. */
const NEW = '.git.new';
const OLD = '.git.old';

/**
 * Writes the history again with every version of every file passed through `edit`, into a repository of its own, and puts
 * it in force in one transaction. Then it takes the place of the old one, at once or, after a crash, at the next start.
 * A change that is committed meanwhile is taken along, and so is what somebody committed by hand on top of ours. Whoever
 * keeps more in `.git` than that keeps all of it: then it throws `conflict`, and nothing has changed.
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
  const isOurs = (oid: string): boolean => store.readTx((r) => findChange(r, oid) !== null);
  const requireAlone = (): void => {
    const now = store.readTx(headOf);
    if (!hasMore(old, { isOurs, onDisk: blobOnDisk(o.work), ours: now === null ? [] : [now] })) return;
    rmSync(join(root, NEW), { recursive: true, force: true });
    const commit = unreadable(old, isOurs);
    throw new XinuError('conflict', 'home/.git holds work of the owner beside the history', {
      reason: 'owners_work',
      ...(commit === null ? {} : { commit }),
    });
  };
  requireAlone();
  rmSync(join(root, NEW), { recursive: true, force: true });
  const fresh = new Repository(join(root, NEW)).make();
  const commits = new Map<string, string>();
  const blobs = new Map<string, string | null>();
  const removed = new Set<string>();
  const blobFor = (path: string, oid: string, byHand = false): string | null => {
    const key = `${Number(byHand)} ${oid} ${path}`;
    const known = blobs.get(key);
    if (known !== undefined) return known;
    const body = old.objects.body(oid, 'blob');
    const text = body.toString('utf8');
    const edited = edit(path, oid, text, byHand);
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
  requireAlone();
  carryKept(old, fresh, {
    ...{ isOurs: (oid) => commits.has(oid), newOf: (oid) => commits.get(oid) ?? null },
    blobFor: (path, oid) => blobFor(path, oid, true),
    message: (text) => edit(MESSAGE, '', text, true) ?? 'made by hand\n',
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
  finishSwap(store, root, o.work, o.clock.now(), true);
  return result;
}

/**
 * Ends a change of histories that the database has decided, from whichever step it had reached. The old folder goes only
 * when the new one holds everything that was in it. When somebody has put more into the old one since, it stays, and the
 * new history goes into it. `isRead`: every object of the new one was read back just now.
 */
export function finishSwap(store: Store, root: string, work: WorkFiles, now: number, isRead = false): void {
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
      const coming = filesAt(fresh, swap);
      const changes = [...new Set([...old.keys(), ...coming.keys()])].map(
        (path) => [path, { before: old.get(path) ?? null, after: coming.get(path) ?? null }] as const,
      );
      showOnDisk(work, new Map(changes), (oid) => fresh.objects.body(oid, 'blob'));
      FAULT: fault('rewrite_files');
      // What was committed by hand since the new history was written, and nothing more comes after it.
      const reopen = before.close();
      const same = applied === null ? new Map<string, string>() : pairs(before, applied, fresh, swap);
      const isOurs = (oid: string): boolean => same.has(oid);
      if (hasMore(before, { isOurs, onDisk: blobOnDisk(work), ours: applied === null ? [] : [applied] })) {
        reopen();
        joinIn(before, fresh, swap, isOurs);
        rmSync(fresh.dir, { recursive: true, force: true });
        work.forgetUntouched();
        ended(store, swap, now);
        return;
      }
      carryKept(before, fresh, {
        ...{ isOurs, newOf: (oid) => same.get(oid) ?? null, message: (text) => text },
        blobFor: (_, oid) => fresh.objects.write('blob', before.objects.body(oid, 'blob')),
      });
      requireWhole(before, fresh, { head: swap, applied, same, isRead });
      fresh.takeSettings(before);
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
  ended(store, swap, now);
}
const ended = (store: Store, swap: string, now: number): void =>
  store.tx((t) => {
    setMeta(t, 'home_applied', swap, now);
    setMeta(t, 'home_swap', null, now);
  });

const blobOnDisk =
  (work: WorkFiles) =>
  (path: string): string | null => {
    try {
      return work.oidAt(path);
    } catch {
      return null;
    }
  };

/** Puts the new history into the old folder, beside what the owner keeps there. */
function joinIn(old: Repository, fresh: Repository, head: string, isOurs: (oid: string) => boolean): void {
  for (const oid of fresh.objects.loose()) {
    const { type, body } = fresh.objects.read(oid);
    old.objects.write(type, body);
  }
  old.moveTo(head, readCommit(old.objects, head).tree, isOurs);
  for (const [name, commit] of fresh.kept()) old.keep(name, commit);
  for (const [name, commit] of fresh.done()) old.keepDone(name, commit);
}

/** Throws unless the new history has every commit, ours and those made by hand, and every object of it can be read. */
function requireWhole(
  old: Repository,
  fresh: Repository,
  o: { head: string; applied: string | null; same: ReadonlyMap<string, string>; isRead: boolean },
): void {
  const { head, applied, same, isRead } = o;
  const [kept, done] = [fresh.kept(), fresh.done()];
  const lacks =
    (applied !== null && [...history(old.objects, applied)].some((c) => !same.has(c.oid))) ||
    [...old.kept()].some(([name, commit]) => !kept.has(name) && !same.has(commit)) ||
    [...old.done()].some(([name, commit]) => !done.has(name) && !same.has(commit));
  if (lacks) throw new XinuError('tool_failed', 'the new history of home/ lacks a commit');
  if (isRead) return;
  for (const tip of [head, ...kept.values(), ...done.values()])
    for (const { tree } of history(fresh.objects, tip))
      for (const oid of filesUnder(fresh.objects, tree).values()) fresh.objects.read(oid);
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
