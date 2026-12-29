import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readHolder } from '../backup/claim.ts';
import { reasonOf, trouble } from '../backup/destination.ts';
import { HelperDestination } from '../backup/helper-destination.ts';
import { type BackupManifest, isNewer } from '../backup/manifest.ts';
import { SealedPlace, type Worker, emptyFolders } from '../backup/place.ts';
import { type KeyBundle, parseBundle } from '../backup/recovery-key.ts';
import { isDigest } from '../backup/set.ts';
import { WorkerLink } from '../backup/worker-link.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { Repository } from '../bots/git/branch.ts';
import { bringHandWork } from '../bots/hand-work.ts';
import { faultAt } from '../engine/fault.ts';
import { XinuError, diskError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import { RULES_FILES } from '../policy/file-state.ts';
import { dataDir } from '../store/datadir.ts';
import { asideOf, writeHandWork } from '../update/aside.ts';
import { HELD, cloneFile } from '../update/folders.ts';
import { isReadable } from '../update/snapshot.ts';
import { fetchSet, fetchSnapshot, partsOf, snapshotOf, verifyStaged } from './fetch.ts';
import { type Found, type Journal, RestoreFiles, isPast } from './journal.ts';
import { dropSessions, readAbout, sessionPlace } from './session.ts';

/**
 * Step `restore` of a start (R-101), once the writer's lock is held and before anything opens the database: puts the
 * files of a restore that Xinu Host has asked for in their places. Without a journal nothing is restored. In any case no
 * plain copy of an earlier process stays.
 */
export async function placeRestore(
  helper: Helper,
  root: string,
  o: { version: string; log?: Logger; free?: () => Promise<number> },
): Promise<void> {
  emptyFolders(join(root, 'backup'));
  const files = new RestoreFiles(root);
  const j = files.journal();
  const session = j?.session;
  if (j === null || isPast(j, 'placed')) {
    files.emptyStaging();
    if (session !== undefined) dropSessions(root);
    return;
  }
  if (session !== undefined && j.former === undefined)
    files.write({ ...j, former: readAbout(root, session).installId });
  const worker = new WorkerLink();
  try {
    await place(files, {
      ...{ worker, version: o.version, ...(o.free === undefined ? {} : { free: o.free }) },
      ...(session === undefined ? {} : { isHere: true as const }),
      async open() {
        // Xinu Host has put the key of the copy in force with the same switch.
        const { value } = await helper.call('system.secret_get', { name: 'backup.key' });
        const key = await parseBundle(value);
        if (session !== undefined) return sessionPlace({ root, id: session, key, worker });
        return sealed({ helper, root, key, worker });
      },
    });
    // From here on the restore needs nothing of it, whatever becomes of the rest.
    if (session !== undefined) dropSessions(root);
    o.log?.info('restore.placed', { kind: j.kind, set: j.set });
  } finally {
    await worker.end();
    emptyFolders(join(root, 'backup'));
  }
}

const sealed = (o: { helper: Helper; root: string; key: KeyBundle; worker: Worker }): SealedPlace =>
  new SealedPlace({
    ...{ to: new HelperDestination({ helper: o.helper, dataDir: o.root }), worker: o.worker, key: o.key },
    backup: join(o.root, 'backup'),
  });

export interface PlaceParts {
  worker: Worker;
  /** The destination with its key, read when it is needed. */
  open: () => Promise<SealedPlace>;
  /** For the weekly test of a set: these of its blobs. */
  sample?: (blobs: BackupManifest['blobs']) => BackupManifest['blobs'];
  /** A test finds what is damaged and asks nobody. */
  isTest?: true;
  /** The sealed files lie on the volume of the data already, and take no room a second time. */
  isHere?: true;
  free?: () => Promise<number>;
  /** The version that restores, for a set that a newer one has made. */
  version?: string;
}

/** The steps `fetched`, `verified` and `placed`. Each can run twice, and the journal moves when one is on the disk. */
export async function place(files: RestoreFiles, p: PlaceParts): Promise<void> {
  const j = files.journal();
  if (j === null) throw new XinuError('conflict', 'no restore is under way');
  try {
    if (!isPast(j, 'fetched')) {
      if (j.kind === 'restore') refuseOverData(files.root);
      FAULT: await faultAt('before_restore_fetched');
      await fetched(files, j, p);
      FAULT: await faultAt('after_restore_fetched');
      files.moved('fetched');
    }
    if (!isPast(j, 'verified')) {
      FAULT: await faultAt('before_restore_verified');
      const found = await verifyStaged({ worker: p.worker, files });
      if (p.isTest !== true) mayGoWithout(j, found);
      files.writeFound(found);
      FAULT: await faultAt('after_restore_verified');
      files.moved('verified');
    }
    FAULT: await faultAt('before_restore_placed');
    await intoPlace(files, j, files.found(), p.worker);
    FAULT: await faultAt('after_restore_placed');
    files.moved('placed');
    files.emptyStaging();
  } catch (e) {
    const known = diskError(e);
    if (['files_lost', 'files_unread'].includes(reasonOf(known) ?? '')) {
      // What was fetched stays for the word of the owner, and `lost.json` with it. Then all of it is looked at again.
      files.failed(known, 'begun');
    } else if (files.journal()?.step === 'fetched') {
      // What does not hold is fetched again from the start, or another set is.
      files.emptyStaging();
      files.failed(known, 'begun');
    } else files.failed(known);
    throw known;
  }
}

/**
 * A restore goes on without a file only when the owner has said so of that file, now or when it was lost. After a rollback what is here already
 * stays, so nothing is lost by it that the snapshot lacks.
 */
function mayGoWithout(j: Journal, found: Found): void {
  if (j.kind === 'rollback') return;
  const past = new Set([...found.letGo, ...(j.without ?? [])]);
  const open = [...found.lost.map((l) => l.plain), ...found.lostBefore].filter((name) => !past.has(name));
  if (open.length === 0) return;
  // Another try may read them, so that comes before any word on going on without.
  const unread = found.lost.some((l) => l.unread === true && !past.has(l.plain));
  throw new XinuError('conflict', `${open.length} files of this backup cannot be opened`, {
    reason: unread ? 'files_unread' : 'files_lost',
  });
}

async function fetched(files: RestoreFiles, j: Journal, p: PlaceParts): Promise<void> {
  const { worker } = p;
  if (j.kind === 'restore')
    return fetchSet({
      ...{ place: await p.open(), worker, set: j.set, files },
      ...(p.sample === undefined ? {} : { sample: p.sample }),
      ...(p.free === undefined ? {} : { free: p.free }),
      ...(p.isHere === undefined ? {} : { isHere: p.isHere }),
      ...(p.isTest === undefined ? {} : { isTest: p.isTest }),
      ...(p.version === undefined ? {} : { version: p.version }),
    });
  return fetchSnapshot({
    ...{ worker, files },
    // Only read, and only when it can be: `minEpoch` is above what this Mac itself has seen.
    async claimed() {
      try {
        return (await readHolder(await p.open())).claim?.epoch ?? 0;
      } catch {
        return 0;
      }
    },
  });
}

/** A restore begins in an empty folder. What lies here now may be the only copy of what it is (rule 22). */
function refuseOverData(root: string): void {
  const dir = dataDir(root);
  const holds = (path: string): boolean => existsSync(path) && readdirSync(path).length > 0;
  if (
    existsSync(dir.database) ||
    holds(dir.blobs) ||
    holds(join(root, 'home')) ||
    holds(join(root, 'ledger'))
  )
    throw new XinuError('conflict', 'this folder already holds the data of an Xinu Bot', {
      reason: 'data_present',
    });
}

/**
 * One file after the other, by renaming. What is in place already is not in staging any more, and is checked instead, so
 * a kill between two files goes on where it was. The ledger here is newer than any snapshot, so a rollback leaves it.
 * What a rollback takes the place of goes aside whole, for the owner (R-542): it has what came after the snapshot.
 */
async function intoPlace(files: RestoreFiles, j: Journal, found: Found, worker: Worker): Promise<void> {
  const { root, staging } = files;
  const { kind, startedAt, edits = [], shown = [] } = j;
  const from = partsOf(staging);
  const dir = dataDir(root);
  const staged = existsSync(from.database);
  if (isPast(j, 'verified') || !staged) {
    // A previous build may have verified this copy. Check the bytes wherever the move stopped.
    const path = staged ? from.database : dir.database;
    const known = isReadable(path);
    if (known === null) lost();
    if (!known) isNewer();
    if ((await worker.do('digest', { path })) !== found.database) lost();
    const home = existsSync(from.home) ? from.home : join(root, 'home');
    if (new Repository(join(home, '.git')).branch() !== found.homeCommit) lost();
    if (
      found.homeDigest !== undefined &&
      (await worker.do('digestLaid', { program: home })) !== found.homeDigest
    )
      lost();
    if (kind === 'restore' && found.ledgerDigest !== undefined) {
      const ledger = existsSync(from.ledger) ? from.ledger : join(root, 'ledger', 'revocations.jsonl');
      if ((await worker.do('digest', { path: ledger })) !== found.ledgerDigest) lost();
    }
    if (found.kept) {
      for (const name of found.blobs) {
        if (!isDigest(name)) lost();
        const before = join(from.blobs, name);
        const blob = existsSync(before) ? before : join(dir.blobs, name);
        if (
          !existsSync(blob) ||
          !lstatSync(blob).isFile() ||
          (await worker.do('digest', { path: blob })) !== name
        )
          throw trouble('blob_missing');
      }
    }
  }
  const move = async (what: string, to: string): Promise<void> => {
    FAULT: await faultAt('before_restore_file');
    renameSync(what, to);
    FAULT: await faultAt('after_restore_file');
  };
  const aside = kind === 'rollback' ? asideOf(root, String(startedAt)) : null;
  if (aside !== null) mkdirSync(join(aside, 'blobs'), { recursive: true, mode: 0o700 });
  /** What lies aside already went there before a kill, so what is here now is no longer what the owner had. */
  const goes = async (here: string, name: string): Promise<void> => {
    if (aside !== null && existsSync(here) && !existsSync(join(aside, name))) {
      openToMove(here);
      await move(here, join(aside, name));
    }
    rmSync(here, { recursive: true, force: true });
  };
  if (staged) {
    // They belong to the database that goes: read together with the new one they would damage it.
    for (const end of ['', '-wal']) await goes(`${dir.database}${end}`, `xinu.db${end}`);
    rmSync(`${dir.database}-shm`, { force: true });
    await move(from.database, dir.database);
  }
  const home = join(root, 'home');
  if (existsSync(from.home)) {
    await goes(home, 'home');
    await move(from.home, home);
  } else if (new Repository(join(home, '.git')).branch() !== found.homeCommit) lost();
  if (aside !== null && existsSync(join(aside, 'home')))
    writeHandWork(
      aside,
      bringHandWork({ aside: join(aside, 'home'), home, commit: found.homeCommit, shown }),
    );
  for (const name of aside !== null && existsSync(from.folders) ? readdirSync(from.folders) : []) {
    const here = join(root, name);
    await goes(here, name);
    await move(join(from.folders, name), here);
  }
  if (aside !== null) {
    for (const file of RULES_FILES) {
      // No history has them: the one with an edit that still fits, and else the one that the copy has taken along.
      const here = join(home, 'rules', file);
      const edited = edits.includes(file) ? join(aside, 'home', 'rules') : snapshotOf(root).rules;
      if (!existsSync(join(edited, file)) || existsSync(here)) continue;
      mkdirSync(dirname(here), { recursive: true, mode: 0o700 });
      rmSync(`${here}.part`, { force: true });
      await cloneFile(join(edited, file), `${here}.part`);
      await move(`${here}.part`, here);
      flushFolder(dirname(here));
    }
    for (const name of Object.keys(HELD)) comeBack(join(aside, name), join(root, name), HELD[name]?.stays);
    // The older data does not know these files, and the daily sweep would delete them.
    const known = new Set([...found.blobs, ...found.lost.map((l) => l.plain), ...found.lostBefore]);
    for (const name of readdirSync(dir.blobs).filter(isDigest)) {
      const [here, there] = [join(dir.blobs, name), join(aside, 'blobs', name)];
      if (!known.has(name)) await move(here, there);
      else if (!existsSync(there)) {
        // The older data may let go of it one day, and what lies aside has to stay whole.
        rmSync(`${there}.part`, { force: true });
        await cloneFile(here, `${there}.part`);
        await move(`${there}.part`, there);
      }
    }
    for (const folder of [join(aside, 'blobs'), aside, dirname(aside), join(root, 'previous')])
      flushFolder(folder);
  }
  for (const name of found.kept ? found.blobs : []) {
    if (!isDigest(name)) lost();
    const before = join(from.blobs, name);
    const after = join(dir.blobs, name);
    if (existsSync(before)) await move(before, after);
    else if (!existsSync(after)) throw trouble('blob_missing');
  }
  if (kind === 'restore' && existsSync(from.ledger))
    await move(from.ledger, join(root, 'ledger', 'revocations.jsonl'));
  for (const folder of [dir.blobs, join(root, 'ledger'), root]) flushFolder(folder);
}

/** A folder can go to another place only while its owner may write in it. Closed, it would stop each start here again. */
function openToMove(path: string): void {
  try {
    if (lstatSync(path).isDirectory()) chmodSync(path, 0o700);
  } catch {
    // It is of another user of this Mac. The move says what is wrong.
  }
}

/** What stays on this Mac whatever the time of the data: out of the folder that went aside, into the one in its place. */
function comeBack(from: string, to: string, stays?: RegExp): void {
  if (stays === undefined || !existsSync(from)) return;
  for (const name of readdirSync(from).filter((n) => stays.test(n))) {
    renameSync(join(from, name), join(to, name));
    flushFolder(to);
  }
  flushFolder(from);
}

function lost(): never {
  throw new XinuError('tool_failed', 'a file of the restore is not where it was put', {
    reason: 'journal_damaged',
  });
}
