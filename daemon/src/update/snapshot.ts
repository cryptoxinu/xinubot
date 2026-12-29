import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { UpdateAdded } from '@xinu/proto';
import { type CopyFacts, dropHandedOver, readFacts } from '../backup/snapshot.ts';
import { withoutHealth } from '../backup/without-health.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { appliedOf, headOf } from '../bots/home-log.ts';
import { XinuError, diskError } from '../errors.ts';
import type { AccountNote } from '../restore/journal.ts';
import { RULES_FILES } from '../policy/file-state.ts';
import { type RulesEdits, rulesEdits } from '../policy/rules-files.ts';
import { snapshotOf } from '../restore/fetch.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { knowsAll } from '../store/migrate.ts';
import { addedSince } from './aside.ts';
import { HELD, cloneFile, copyFolder, sizeOf } from './folders.ts';
import { takenAway } from './taken.ts';
import { type Went, wentSince } from './went.ts';

/** `previous/snapshot/snapshot.json`, written last: without it the copy is not whole and counts as none. */
export interface SnapshotNote {
  v: 1;
  at: number;
  /** The build that made it, and that can read it. */
  version: string;
  schemaVersion: number;
  epoch: number;
  /** The folders of `HELD` that are in it. Without this the build that made it knew of none, and they stay as they are. */
  folders?: string[];
}

/**
 * The copy that the way back of the update before needs. It lies here while a later update makes its own, until that one
 * has begun its trial or has come to nothing.
 */
const EARLIER = 'snapshot-before';
const folderOf = (root: string, name?: string): string => dirname(snapshotOf(root, name).database);

export function snapshotNote(root: string, name?: string): SnapshotNote | null {
  const { about, database, pack } = snapshotOf(root, name);
  if (![about, database, pack].every((p) => existsSync(p))) return null;
  try {
    const n = JSON.parse(readFileSync(about, 'utf8')) as Partial<SnapshotNote> | null;
    const right =
      n?.v === 1 &&
      typeof n.version === 'string' &&
      [n.at, n.schemaVersion, n.epoch].every((x) => Number.isSafeInteger(x)) &&
      (n.folders === undefined || (Array.isArray(n.folders) && n.folders.every((f) => f in HELD)));
    return right ? (n as SnapshotNote) : null;
  } catch {
    return null;
  }
}

/** Every copy, also the one that an earlier update has left. */
export function dropSnapshot(root: string): void {
  drop(root);
  dropEarlier(root);
}
/** Each copy that is older than this. */
export function dropOlder(root: string, than: number): void {
  for (const name of [undefined, EARLIER]) {
    const note = snapshotNote(root, name);
    if (note !== null && note.at < than) drop(root, name);
  }
}
export const dropEarlier = (root: string): void => drop(root, EARLIER);
/** The note goes first, so that a kill in the middle leaves nothing that looks whole. */
function drop(root: string, name?: string): void {
  const folder = folderOf(root, name);
  if (!existsSync(folder)) return;
  rmSync(snapshotOf(root, name).about, { force: true });
  flushFolder(folder);
  rmSync(folder, { recursive: true, force: true });
  flushFolder(dirname(folder));
}
function move(root: string, from: string | undefined, to: string | undefined): void {
  renameSync(folderOf(root, from), folderOf(root, to));
  flushFolder(dirname(folderOf(root)));
}

/**
 * After an update that came to nothing only the copy that `version` has made stays, at its place: the way back of the
 * update before needs it. Undefined: there is no such way back.
 */
export function keepSnapshotOf(root: string, version: string | undefined): void {
  if (version === undefined) return dropSnapshot(root);
  if (snapshotNote(root)?.version !== version) {
    drop(root);
    if (snapshotNote(root, EARLIER)?.version === version) move(root, EARLIER, undefined);
  }
  dropEarlier(root);
}
/**
 * The same for a build that runs again and waits, and only when that copy is there and can be read here: false, and nothing
 * is touched, when not.
 */
export function bringSnapshotOf(root: string, version: string): boolean {
  const isThere = [undefined, EARLIER].some(
    (name) =>
      snapshotNote(root, name)?.version === version && isReadable(snapshotOf(root, name).database) === true,
  );
  if (isThere) keepSnapshotOf(root, version);
  return isThere;
}

/**
 * Bytes that the copy takes: the files of `blobs/` share theirs on the volume of the data. The copy of an earlier update
 * is not in it, as it lies there already and what is free is counted without its room.
 */
export const snapshotSize = (database: string): number =>
  [database, `${database}-wal`].reduce(
    (sum, p) => sum + (statSync(p, { throwIfNoEntry: false })?.size ?? 0),
    Object.keys(HELD).reduce((sum, name) => sum + sizeOf(join(dirname(database), name)), 0),
  );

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
  if (snapshotNote(o.root) !== null && snapshotNote(o.root, EARLIER) === null) {
    dropEarlier(o.root);
    move(o.root, undefined, EARLIER);
  } else drop(o.root);
  try {
    mkdirSync(to.blobs, { recursive: true, mode: 0o700 });
    await o.store.snapshotInto(to.database);
    const facts = factsOf(to.database);
    if (facts.homeCommit === null) throw new XinuError('tool_failed', 'there is no history of the files');
    writeFileSync(to.pack, await o.history(facts.homeCommit), { flag: 'wx', mode: 0o600, flush: true });
    for (const { sha256 } of facts.blobs) await cloneFile(join(o.blobs, sha256), join(to.blobs, sha256));
    mkdirSync(to.folders, { mode: 0o700 });
    for (const [name, { stays }] of Object.entries(HELD))
      await copyFolder(join(o.root, name), join(to.folders, name), stays);
    await copyRules(join(o.root, 'home', 'rules'), to.rules);
    for (const f of [to.blobs, to.folders, folder]) flushFolder(f);
    const { schemaVersion, epoch } = facts;
    const folders = Object.keys(HELD);
    const note: SnapshotNote = { v: 1, at: o.now, version: o.version, schemaVersion, epoch, folders };
    writeFileSync(to.about, JSON.stringify(note), { flag: 'wx', mode: 0o600, flush: true });
    flushFolder(folder);
    flushFolder(dirname(folder));
    return note;
  } catch (e) {
    drop(o.root);
    throw diskError(e);
  }
}

/** They stand in no history, and an edit in one of them may wait for the owner. */
async function copyRules(from: string, to: string): Promise<void> {
  mkdirSync(to, { mode: 0o700 });
  for (const file of RULES_FILES)
    if (lstatSync(join(from, file), { throwIfNoEntry: false })?.isFile() === true)
      await cloneFile(join(from, file), join(to, file));
  flushFolder(to);
}

/**
 * Makes the fresh copy one file, without what no copy has, and says what is in it. Nor has it anything of Apple Health
 * (R-642, point 6).
 */
function factsOf(database: string): CopyFacts {
  const db = openDatabase(database, { waitMs: 0 });
  try {
    // One file, without a log beside it that would have to be copied along.
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec('PRAGMA secure_delete = ON');
    db.transaction(() => dropHandedOver(db));
    withoutHealth(db);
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

/** What the data that a way back leaves behind says, as the data that comes back cannot know it. */
export interface Left extends ReturnType<typeof takenAway>, RulesEdits {
  epoch: number;
  accounts: AccountNote[] | null;
  added: UpdateAdded;
  /** What was sent since. Null: it cannot be read here. */
  went: Went | null;
  /** The commits that the files of `home/` were made from. While one takes the place of the other these are two. */
  shown: string[];
}
/** The same for a database that is open here. */
export const leftNow = (r: Reader, root: string, epoch: number, since: number): Left => ({
  ...{ epoch, accounts: accountNotes(r) },
  ...leftIn(r, root, since),
});
/** What is found by holding it against the copy. */
function leftIn(r: Reader, root: string, since: number): Omit<Left, 'epoch' | 'accounts'> {
  let copy: SqlDriver | null = null;
  try {
    copy = openDatabase(snapshotOf(root).database, { waitMs: 1000, readOnly: true });
  } catch {
    // Without a copy that can be read there is no way back either.
  }
  try {
    return {
      added: addedSince(r, since),
      went: wentSince(r, since),
      shown: shownIn(r),
      ...rulesEdits(r, copy, join(root, 'home')),
      ...takenAway({ newer: r, older: copy, since, home: join(root, 'home') }),
    };
  } finally {
    copy?.close();
  }
}
function shownIn(r: Reader): string[] {
  try {
    return [...new Set([headOf(r), appliedOf(r)])].filter((c) => c !== null);
  } catch {
    return [];
  }
}

/** Of a database that a newer build has changed, and that only it can open. Null: it cannot be read here. */
export function leftBehind(root: string, database: string, since: number): Left | null {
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
    if (!Number.isSafeInteger(epoch)) return null;
    return { epoch, accounts, ...leftIn(db, root, since) };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
/** Whether this program knows every migration of the database there; null when nobody can say. */
export function isReadable(database: string): boolean | null {
  if (!existsSync(database)) return null;
  let db: SqlDriver | null = null;
  try {
    db = openDatabase(database, { waitMs: 1000, readOnly: true });
    return knowsAll(db);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
