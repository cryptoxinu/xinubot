import { constants, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type CopyFacts, readFacts } from '../backup/snapshot.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { XinuError, diskError } from '../errors.ts';
import type { AccountNote } from '../restore/journal.ts';
import { snapshotOf } from '../restore/fetch.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import type { SqlDriver, Store } from '../store/index.ts';

/** `previous/snapshot/snapshot.json`, written last: without it the copy is not whole and counts as none. */
export interface SnapshotNote {
  v: 1;
  at: number;
  /** The build that made it, and that can read it. */
  version: string;
  schemaVersion: number;
  epoch: number;
}

const folderOf = (root: string): string => dirname(snapshotOf(root).database);

export function snapshotNote(root: string): SnapshotNote | null {
  const { about, database, pack } = snapshotOf(root);
  if (![about, database, pack].every((p) => existsSync(p))) return null;
  try {
    const n = JSON.parse(readFileSync(about, 'utf8')) as Partial<SnapshotNote> | null;
    const right =
      n?.v === 1 &&
      typeof n.version === 'string' &&
      [n.at, n.schemaVersion, n.epoch].every((x) => Number.isSafeInteger(x));
    return right ? (n as SnapshotNote) : null;
  } catch {
    return null;
  }
}

/** The note goes first, so that a kill in the middle leaves nothing that looks whole. */
export function dropSnapshot(root: string): void {
  const folder = folderOf(root);
  if (!existsSync(folder)) return;
  rmSync(snapshotOf(root).about, { force: true });
  flushFolder(folder);
  rmSync(folder, { recursive: true, force: true });
  flushFolder(dirname(folder));
}

/** Bytes that the copy takes: the files of `blobs/` share theirs on the volume of the data. */
export const snapshotSize = (database: string): number =>
  [database, `${database}-wal`].reduce(
    (sum, p) => sum + (statSync(p, { throwIfNoEntry: false })?.size ?? 0),
    0,
  );

/** Clones where the volume can, and copies where it cannot. */
export async function cloneFile(from: string, to: string): Promise<void> {
  await copyFile(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  const file = await open(to, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/**
 * Everything that the owner has, as it is while the system stands still, for a build that cannot read what the next one
 * makes of it. L34 puts it back (`placeRestore`, journal of the kind `rollback`).
 */
export async function makeSnapshot(o: {
  root: string;
  blobs: string;
  store: Pick<Store, 'snapshotInto'>;
  history: (commit: string) => Promise<Uint8Array>;
  now: number;
  version: string;
}): Promise<SnapshotNote> {
  const to = snapshotOf(o.root);
  const folder = folderOf(o.root);
  dropSnapshot(o.root);
  try {
    mkdirSync(to.blobs, { recursive: true, mode: 0o700 });
    await o.store.snapshotInto(to.database);
    const facts = factsOf(to.database);
    if (facts.homeCommit === null) throw new XinuError('tool_failed', 'there is no history of the files');
    writeFileSync(to.pack, await o.history(facts.homeCommit), { flag: 'wx', mode: 0o600, flush: true });
    for (const { sha256 } of facts.blobs) await cloneFile(join(o.blobs, sha256), join(to.blobs, sha256));
    for (const f of [to.blobs, folder]) flushFolder(f);
    const { schemaVersion, epoch } = facts;
    const note: SnapshotNote = { v: 1, at: o.now, version: o.version, schemaVersion, epoch };
    writeFileSync(to.about, JSON.stringify(note), { flag: 'wx', mode: 0o600, flush: true });
    flushFolder(folder);
    flushFolder(dirname(folder));
    return note;
  } catch (e) {
    dropSnapshot(o.root);
    throw diskError(e);
  }
}

function factsOf(database: string): CopyFacts {
  const db = openDatabase(database, { waitMs: 0 });
  try {
    // One file, without a log beside it that would have to be copied along.
    db.exec('PRAGMA journal_mode = DELETE');
    return readFacts(db);
  } finally {
    db.close();
  }
}

type Reader = Pick<SqlDriver, 'prepare'>;
/**
 * What the database that is left behind says of the connected accounts, for `settleAccounts` of a rollback: the secrets
 * stay as they are, so the older rows must not speak against them.
 */
export function accountNotes(r: Reader): AccountNote[] {
  return r
    .prepare('SELECT id, state, paused, binding, generation, config FROM accounts ORDER BY id')
    .all()
    .map((row) => {
      const { connection } = JSON.parse(String(row['config'])) as {
        connection?: { inForce?: number; suite?: string; localOnly?: boolean };
      };
      return {
        ...{
          id: String(row['id']),
          state: row['state'] as AccountNote['state'],
          paused: row['paused'] === 1,
        },
        ...{ binding: Number(row['binding']), generation: Number(row['generation']) },
        ...(connection?.inForce === undefined ? {} : { inForce: connection.inForce }),
        ...(connection?.suite === undefined ? {} : { suite: connection.suite }),
        ...(connection?.localOnly === true ? { localOnly: true as const } : {}),
      };
    });
}

/** Of a database that a newer build has changed, and that only it can open. Null: it cannot be read here. */
export function leftBehind(database: string): { epoch: number; accounts: AccountNote[] | null } | null {
  let db: SqlDriver | null = null;
  try {
    db = openDatabase(database, { waitMs: 1000, readOnly: true });
    const epoch = Number(db.prepare("SELECT value FROM meta WHERE key = 'epoch'").get()?.['value']);
    let accounts: AccountNote[] | null = null;
    try {
      accounts = accountNotes(db);
    } catch {
      // The newer build keeps them in another way. Each account then asks for a sign-in, and no slot is guessed.
    }
    return Number.isSafeInteger(epoch) ? { epoch, accounts } : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
/** The version of the schema that lies there; null when nobody can say. */
export function schemaOf(database: string): number | null {
  if (!existsSync(database)) return null;
  let db: SqlDriver | null = null;
  try {
    db = openDatabase(database, { waitMs: 1000, readOnly: true });
    const v = Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.['value']);
    return Number.isSafeInteger(v) ? v : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
