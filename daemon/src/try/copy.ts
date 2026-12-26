import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkerLink } from '../backup/worker-link.ts';
import { type CopyFacts, readFacts } from '../backup/snapshot.ts';
import { XinuError, diskError } from '../errors.ts';
import { type DataDir, dataDir } from '../store/datadir.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import type { Store } from '../store/index.ts';
import { cloneFile } from '../update/folders.ts';
import { TRY_MS, TryFolder } from './folder.ts';
import { strip } from './strip.ts';

export interface CopyParts {
  root: string;
  blobs: string;
  store: Pick<Store, 'snapshotInto'>;
  /** The history of `home/` up to this commit. */
  history: (commit: string) => Promise<Uint8Array>;
  worker: Pick<WorkerLink, 'do'>;
  now: number;
  /** The build that will run on it. */
  version: string;
  /** The public half of the key that is made for this try-out alone. */
  devicePub: string;
}

/**
 * The data of the owner as it is now, in a data folder of its own, for a try-out (R-569). The bots go on meanwhile. The
 * database, the files that it refers to and `home/` are all: the house, the sign-ins, the profiles of the browser and
 * the ledger stay where they are, and so does every other folder.
 */
export async function copyForTry(o: CopyParts): Promise<DataDir> {
  const folder = new TryFolder(o.root);
  const to = dataDir(folder.data);
  folder.begin();
  try {
    await o.store.snapshotInto(to.database);
    const { homeCommit, blobs, openPurges } = stripped(to.database, o.devicePub);
    if (homeCommit === null) throw new XinuError('tool_failed', 'there is no history of the files');
    // It would hold what the owner is just having forgotten.
    if (openPurges.length > 0)
      throw new XinuError('conflict', 'something is being forgotten just now', { reason: 'purge_running' });
    const pack = join(folder.data, 'home.pack');
    writeFileSync(pack, await o.history(homeCommit), { flag: 'wx', mode: 0o600 });
    await o.worker.do('unpack', { pack, to: join(folder.data, 'home'), commit: homeCommit });
    rmSync(pack);
    mkdirSync(to.blobs, { recursive: true, mode: 0o700 });
    for (const { sha256 } of blobs) await cloneFile(join(o.blobs, sha256), join(to.blobs, sha256));
    folder.isWhole({ v: 1, at: o.now, endsAt: o.now + TRY_MS, version: o.version });
    return to;
  } catch (e) {
    folder.remove();
    throw diskError(e);
  }
}

function stripped(database: string, devicePub: string): CopyFacts {
  const db = openDatabase(database, { waitMs: 0 });
  try {
    strip(db, { devicePub });
    db.exec('PRAGMA journal_mode = DELETE');
    return readFacts(db);
  } finally {
    db.close();
  }
}
