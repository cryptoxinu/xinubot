import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteId } from '@xinu/proto';
import type { WorkerLink } from '../backup/worker-link.ts';
import { faultAt } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import { RestoreFiles } from '../restore/journal.ts';
import { snapshotOf } from '../restore/fetch.ts';
import { type DataDir, dataDir } from '../store/datadir.ts';
import { UpdateFiles, type UpdateJournal } from './journal.ts';
import { isTaken } from './service.ts';
import { cloneFile } from './folders.ts';
import { type SnapshotNote, isReadable, keepSnapshotOf, snapshotNote } from './snapshot.ts';

/**
 * A newer build has changed the database and did not come up, so this one, which runs again, cannot read it. Nothing is
 * switched by itself then (R-334): it works on a copy of the data from before, and answers a few routes until the owner has
 * signed the way back, or has the newer build tried once more.
 */
export interface Waits {
  /** The data folder itself, which stays as the newer build left it. */
  root: string;
  database: string;
  journal: UpdateJournal;
  note: SnapshotNote;
}

export const OPEN_WHILE_WAITING: ReadonlySet<RouteId> = new Set<RouteId>([
  ...(['POST /hello', 'GET /update', 'POST /update/back', 'POST /update/again'] as const),
]);

/** Null: this is a start like any other. It changes nothing but where a copy lies. */
export function waitsFor(root: string): Waits | null {
  const files = new UpdateFiles(root);
  // Also the newer build that was good, and fell and fell after that.
  const journal = [files.journal(), files.kept()].find((j) => j !== null && j.step !== 'preparing') ?? null;
  const back = files.back();
  if (journal === null) return null;
  // The owner has signed it. Where the builds change, this one runs only because Xinu Host agreed.
  if (back !== null && (back.swaps || back.step !== 'asked')) return null;
  const { database } = dataDir(root);
  if (isReadable(database) !== false) return null;
  if (new RestoreFiles(root).journal() !== null) return null;
  // The newer build fell while it got yet another one ready, and has laid the copy of this one beside its own.
  if (files.journal()?.step === 'preparing') keepSnapshotOf(root, journal.from);
  const note = snapshotNote(root);
  if (note === null || isReadable(snapshotOf(root).database) !== true) return null;
  return { root, database, journal, note };
}

/** The copy that the listener works on: made anew at each start, and gone with the end of the update. */
export async function listenerCopy(w: Waits, worker: Pick<WorkerLink, 'do'>): Promise<DataDir> {
  const { listener } = new UpdateFiles(w.root);
  const from = snapshotOf(w.root);
  const to = dataDir(listener);
  rmSync(listener, { recursive: true, force: true });
  mkdirSync(listener, { recursive: true, mode: 0o700 });
  await cloneFile(from.database, to.database);
  const { facts } = await worker.do('examine', { path: to.database });
  if (facts.homeCommit === null)
    throw new XinuError('tool_failed', 'the copy from before the update is not whole', {
      reason: 'no_snapshot',
    });
  await worker.do('unpack', { pack: from.pack, to: join(listener, 'home'), commit: facts.homeCommit });
  return to;
}

/**
 * Before the step `restore`: a way back that Xinu Host has agreed to becomes a restore of the kind `rollback`, once. When
 * the schema had not changed the data stays where it is.
 */
export async function turnBack(root: string, version: string): Promise<void> {
  const files = new UpdateFiles(root);
  const back = files.back();
  if (back === null || back.step === 'returned' || !isTaken(back, version)) return;
  if (back.dataFrom !== undefined) {
    const restore = new RestoreFiles(root);
    if (restore.journal() === null) {
      mkdirSync(join(root, 'restore'), { recursive: true, mode: 0o700 });
      const { minEpoch, startedAt, accounts = null } = back;
      restore.write({
        ...{ v: 1, kind: 'rollback', set: `before ${back.from}`, step: 'begun' },
        ...{ minEpoch, startedAt, accounts },
      });
    }
  }
  FAULT: await faultAt('before_update_back_returned');
  files.writeBack({ ...back, step: 'returned' });
  FAULT: await faultAt('after_update_back_returned');
}
