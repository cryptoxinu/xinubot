import { mkdirSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { keyIdOf } from '@xinu/proto/keys';
import type { WorkerLink } from '../backup/worker-link.ts';
import type { HomeFile } from '../bots/home-repo.ts';
import { XinuError, diskError } from '../errors.ts';
import { dataDir, isAway } from '../store/datadir.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import type { Store } from '../store/index.ts';
import { cloneFile } from '../update/folders.ts';
import { TRY_MS, type TryFolder, type TryNote } from './folder.ts';

/** So often a copy is begun again, as a file that it names was swept away meanwhile. */
const TIMES = 3;
/** After so many files it is looked again whether the disk still has room. */
const LOOK_EVERY = 50;

export interface CopyParts {
  folder: TryFolder;
  /** Which copy it will be. */
  id: string;
  blobs: string;
  store: Pick<Store, 'snapshotInto'>;
  /** The history of `home/` up to this commit. */
  history: (commit: string) => Promise<Uint8Array>;
  /** What the owner wrote into `home/` by hand and no bot has taken yet. */
  edits: () => Promise<readonly HomeFile[]>;
  /** Of a file that is not in its place: whether it is there after all, was swept away since the copy began, or is lost. */
  missing: (sha256: string) => Promise<'here' | 'swept' | 'lost'>;
  worker: Pick<WorkerLink, 'do'>;
  now: number;
  /** The build that will run on it, and the one that makes it. */
  version: string;
  by: string;
  /** Whether its bots may ask a model. */
  model: boolean;
  /** The digest of the app of a newer build. */
  laid?: string;
  /** False once nobody wants it any more. It is asked at each step. */
  goesOn: () => boolean;
  /** Throws when the disk has not enough room left. */
  room: () => Promise<void>;
}

class Swept extends Error {}
export const ended = (): XinuError => new XinuError('conflict', 'the try-out was ended', { reason: 'ended' });

/**
 * The data of the owner as it is now, in a data folder of its own, for a try-out (R-569). The bots go on meanwhile: what
 * takes long is done in a thread of its own or by the system, and between two steps an end is seen. The database, the
 * files that it refers to and `home/` are all: the house, the sign-ins, the profiles of the browser and the ledger stay
 * where they are, and so does every other folder.
 */
export async function copyForTry(o: CopyParts): Promise<TryNote> {
  for (let n = 1; ; n += 1) {
    try {
      const { epoch, forgotten } = await copied(o);
      const note: TryNote = {
        ...{ v: 1, id: o.id, at: o.now, endsAt: o.now + TRY_MS, version: o.version, by: o.by },
        ...{ epoch, forgotten, model: o.model, spentMicro: 0, heldMicro: 0 },
        ...(o.laid === undefined ? {} : { laid: o.laid }),
      };
      o.folder.write(note);
      return note;
    } catch (e) {
      if (!(e instanceof Swept)) throw diskError(e);
      if (n === TIMES) throw new XinuError('tool_failed', 'the files of the copy went while it was made');
    }
  }
}

async function copied(o: CopyParts): Promise<{ epoch: number; forgotten: number }> {
  const go = async (): Promise<void> => {
    if (!o.goesOn()) throw ended();
    await o.room();
    if (!o.goesOn()) throw ended();
  };
  await go();
  const data = await o.folder.begin(o.id);
  const to = dataDir(data);
  try {
    await o.store.snapshotInto(to.database, o.goesOn);
  } catch (e) {
    throw o.goesOn() ? e : ended();
  }
  const edits = await o.edits();
  await go();
  const { facts, forgotten } = await o.worker.do('stripForTry', { database: to.database });
  const { homeCommit, blobs, openPurges, epoch } = facts;
  if (homeCommit === null) throw new XinuError('tool_failed', 'there is no history of the files');
  // It would hold what the owner is just having forgotten.
  if (openPurges.length > 0)
    throw new XinuError('conflict', 'something is being forgotten just now', { reason: 'purge_running' });
  await go();
  const [pack, home] = [join(data, 'home.pack'), join(data, 'home')];
  await writeFile(pack, await o.history(homeCommit), { flag: 'wx', mode: 0o600 });
  await o.worker.do('unpack', { pack, to: home, commit: homeCommit });
  await rm(pack);
  for (const { path, text } of edits) await putEdit(join(home, path), text);
  mkdirSync(to.blobs, { recursive: true, mode: 0o700 });
  for (const [i, { sha256 }] of blobs.entries()) {
    if (i % LOOK_EVERY === 0) await go();
    if (!o.goesOn()) throw ended();
    await cloneOne(o, sha256, join(to.blobs, sha256));
  }
  return { epoch, forgotten };
}

/** As it stands in the real `home/`, so that the bots of the copy see that the owner has written there. */
async function putEdit(path: string, text: string | null): Promise<void> {
  if (text === null) return rm(path, { force: true });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, text, { mode: 0o600 });
}

async function cloneOne(o: CopyParts, sha256: string, to: string): Promise<void> {
  const from = join(o.blobs, sha256);
  try {
    return await cloneFile(from, to);
  } catch (e) {
    if (!isAway(e)) throw e;
  }
  const what = await o.missing(sha256);
  if (what === 'swept') throw new Swept();
  // One that is lost in the real data is lost in the copy too.
  if (what === 'here') await cloneFile(from, to);
}

/** At each start of a try-out, in its own process: the real daemon speaks to it with a new key, which is kept nowhere. */
export function speaksAs(database: string, pub: string): void {
  const db = openDatabase(database, { waitMs: 0 });
  try {
    db.prepare('UPDATE devices SET sign_pub = ?, sign_key_id = ?').run([pub, keyIdOf(pub)]);
  } finally {
    db.close();
  }
}
