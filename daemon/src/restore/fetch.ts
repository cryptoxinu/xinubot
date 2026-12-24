import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { statfs } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { readHolder } from '../backup/claim.ts';
import { reasonOf, trouble } from '../backup/destination.ts';
import { type BackupManifest, damaged, isNewer } from '../backup/manifest.ts';
import type { SealedPlace, Worker } from '../backup/place.ts';
import { type Check, manifestOf } from '../backup/service.ts';
import { blobName, inSet, readSetName } from '../backup/set.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { DISK_FLOOR } from '../engine/disk.ts';
import { XinuError, diskError } from '../errors.ts';
import { readCopy } from '../ledger/copy.ts';
import { shippedMigrations } from '../store/migrate.ts';
import type { Found, RestoreFiles } from './journal.ts';

/** The plain parts in `restore/staging/`. */
export const partsOf = (staging: string) => ({
  manifest: join(staging, 'manifest.json'),
  database: join(staging, 'db.sqlite'),
  pack: join(staging, 'home.pack'),
  home: join(staging, 'home'),
  blobs: join(staging, 'blobs'),
  ledger: join(staging, 'revocations.jsonl'),
});

/** What a set names, or a snapshot of this Mac. */
type Wanted = Pick<BackupManifest, 'epoch' | 'headSeq' | 'schemaVersion' | 'homeCommit' | 'auditHead'> & {
  blobs: string[];
};
/** What is known before anything is opened. */
interface Fetched extends Pick<Found, 'setAt' | 'ledgerN' | 'keys' | 'claimEpoch' | 'ledgerCopy'> {
  wanted: Wanted;
  tried: string[];
}

/** Brings a set into staging, opened. What is there already with the right digest is kept (step `fetched`). */
export async function fetchSet(o: {
  place: SealedPlace;
  worker: Worker;
  set: string;
  files: RestoreFiles;
  /** Takes this many of the blobs, chosen at random; without it all of them. */
  sample?: number;
  free?: () => Promise<number>;
}): Promise<void> {
  const { place, worker, set, files } = o;
  const parts = partsOf(files.staging);
  if (readSetName(set) === null) throw new XinuError('not_found', 'there is no such set');
  if (!(await place.to.stat()).present) throw trouble('destination_missing');
  if ((await place.checkFormat({ write: false })) === 'new')
    throw new XinuError('not_found', 'this folder holds no backup', { reason: 'no_backup' });
  const m = await manifestOf(place, set);
  // Before anything large is fetched for nothing.
  if (m.schemaVersion > shippedMigrations().length) isNewer();
  const { claim } = await readHolder(place);
  const copy = await ledgerOf(place);
  mkdirSync(parts.blobs, { recursive: true, mode: 0o700 });
  const blobs = o.sample === undefined ? m.blobs : someOf(m.blobs, o.sample);
  // The owner may have tried another set before this one.
  const named = new Set(blobs.map((b) => b.plain));
  for (const name of readdirSync(parts.blobs)) if (!named.has(name)) rmSync(join(parts.blobs, name));
  rmSync(parts.ledger, { force: true });
  await isThere(place, m);
  await room(files, [...m.files, ...blobs], o.free);

  for (const f of m.files) {
    const to = f.name === 'db.age' ? parts.database : parts.pack;
    if ((await worker.do('digest', { path: to })) === f.plainSha256) continue;
    rmSync(to, { force: true });
    const made = await place.getFile(inSet(set, f.name), to);
    if (made.sha256 !== f.sha256 || made.plainSha256 !== f.plainSha256 || made.size !== f.size)
      damaged(f.name === 'db.age' ? 'database' : 'history of the files');
  }
  for (const b of blobs) {
    const to = join(parts.blobs, b.plain);
    if ((await worker.do('digest', { path: to })) === b.plain) continue;
    rmSync(to, { force: true });
    try {
      const made = await place.getFile(blobName(b.stored), to);
      if (made.sha256 !== b.stored || made.plainSha256 !== b.plain || made.size !== b.size)
        damaged('stored file');
    } catch (e) {
      throw reasonOf(e) === 'file_missing' ? trouble('blob_missing') : e;
    }
  }
  if (copy !== null) writeNew(parts.ledger, copy.text);
  const { epoch, headSeq, schemaVersion, homeCommit, auditHead } = m;
  const fetched: Fetched = {
    ...{ setAt: m.at, ledgerN: m.ledgerN, claimEpoch: claim?.epoch ?? 0 },
    keys: [...new Set([...(copy?.keys ?? []), m.identityPub])],
    ledgerCopy: copy === null ? 'missing' : 'ok',
    wanted: { epoch, headSeq, schemaVersion, homeCommit, auditHead, blobs: m.blobs.map((b) => b.plain) },
    tried: blobs.map((b) => b.plain),
  };
  writeNew(parts.manifest, JSON.stringify(fetched));
  flushFolder(parts.blobs);
  flushFolder(files.staging);
}

/** The same from `previous/snapshot/`, which stays as it is, so that a kill in the middle of a rollback loses nothing. */
export async function fetchSnapshot(o: {
  worker: Worker;
  files: RestoreFiles;
  /** The claim at the destination, when that is there. */
  claimed: () => Promise<number>;
}): Promise<void> {
  const { worker, files } = o;
  const from = snapshotOf(files.root);
  const parts = partsOf(files.staging);
  files.emptyStaging();
  mkdirSync(parts.blobs, { mode: 0o700 });
  if (!existsSync(from.database) || !existsSync(from.pack))
    throw new XinuError('not_found', 'the copy from before the update is not there', {
      reason: 'no_snapshot',
    });
  clone(from.database, parts.database);
  clone(from.pack, parts.pack);
  const facts = await worker.do('clean', { path: parts.database });
  if (facts.schemaVersion > shippedMigrations().length) isNewer();
  for (const { sha256 } of facts.blobs) {
    const path = join(from.blobs, sha256);
    if (!existsSync(path)) throw trouble('blob_missing');
    clone(path, join(parts.blobs, sha256));
  }
  const blobs = facts.blobs.map((b) => b.sha256);
  const { epoch, headSeq, schemaVersion, auditHead, ledgerN } = facts;
  const homeCommit = facts.homeCommit ?? damaged('database');
  const at = readFileSync(from.about, 'utf8');
  const fetched: Fetched = {
    ...{ setAt: (JSON.parse(at) as { at: number }).at, ledgerN, keys: [], ledgerCopy: 'ok', tried: blobs },
    claimEpoch: await o.claimed(),
    wanted: { epoch, headSeq, schemaVersion, homeCommit, auditHead, blobs },
  };
  writeNew(parts.manifest, JSON.stringify(fetched));
  flushFolder(parts.blobs);
  flushFolder(files.staging);
}

/** What L33 leaves before an update. `about`: `{at}`. */
export const snapshotOf = (root: string) => {
  const at = join(root, 'previous', 'snapshot');
  return {
    ...{ database: join(at, 'xinu.db'), pack: join(at, 'home.pack'), blobs: join(at, 'blobs') },
    about: join(at, 'snapshot.json'),
  };
};

/**
 * Reads everything in staging again, against what the set says of itself and against each other, and makes `home/`
 * (step `verified`). Whatever is wrong, the data folder has not been touched.
 */
export async function verifyStaged(o: { worker: Worker; files: RestoreFiles }): Promise<Found> {
  const { worker, files } = o;
  const parts = partsOf(files.staging);
  const f = JSON.parse(readFileSync(parts.manifest, 'utf8')) as Fetched;
  const { wanted } = f;
  const { facts, audit } = await worker.do('examine', { path: parts.database });
  const same = (['epoch', 'headSeq', 'schemaVersion', 'homeCommit'] as const).every(
    (k) => facts[k] === wanted[k],
  );
  const head = facts.auditHead.n === wanted.auditHead.n && facts.auditHead.hash === wanted.auditHead.hash;
  if (!same || !head || !audit.ok) damaged(audit.ok ? 'database' : 'audit log');
  const named = new Set(wanted.blobs);
  if (facts.blobs.length !== named.size || facts.blobs.some((b) => !named.has(b.sha256)))
    throw trouble('blob_missing');
  for (const sha256 of f.tried) {
    const got = await worker.do('digest', { path: join(parts.blobs, sha256) });
    if (got !== sha256) throw trouble('blob_missing');
  }
  rmSync(parts.home, { recursive: true, force: true });
  await worker.do('unpack', { pack: parts.pack, to: parts.home, commit: wanted.homeCommit });
  const database = (await worker.do('digest', { path: parts.database })) ?? damaged('database');
  flushFolder(files.staging);
  const checks: Check[] = [
    ...['seal', 'database', 'audit', 'home'].map((name) => ({ name, ok: true })),
    { name: 'blobs', ok: true, detail: `${f.tried.length} of ${wanted.blobs.length} opened` },
    f.ledgerCopy === 'ok'
      ? { name: 'ledger', ok: true }
      : { name: 'ledger', ok: false, detail: 'there is no copy of the ledger' },
  ];
  const { setAt, ledgerN, keys, claimEpoch, ledgerCopy } = f;
  return {
    ...{ v: 1, setAt, ledgerN, keys, claimEpoch, ledgerCopy, checks, database },
    ...{ epoch: wanted.epoch, auditHead: wanted.auditHead, homeCommit: wanted.homeCommit },
    ...{ blobs: wanted.blobs, tried: f.tried.length },
  };
}

/** The ledger as it lies there; null when there is none, or none that can be opened (rule 23). */
async function ledgerOf(place: SealedPlace): Promise<{ keys: string[]; text: string } | null> {
  try {
    const text = await place.getText('ledger.age');
    if (text === null) return null;
    const { keys } = readCopy(text);
    return { keys, text: text.slice(text.indexOf('\n') + 1) };
  } catch (e) {
    if (['set_damaged', 'set_forged'].includes(reasonOf(e) ?? '')) return null;
    throw e;
  }
}

/** Every blob that the manifest names lies there with its size, before the first one is fetched. */
async function isThere(place: SealedPlace, m: BackupManifest): Promise<void> {
  const there = new Map((await place.to.list('blobs/')).map((f) => [f.name, f.size]));
  if (m.blobs.some((b) => there.get(blobName(b.stored)) !== b.size)) throw trouble('blob_missing');
}

/** Each file is on this disk twice for a moment, sealed and opened. */
async function room(
  files: RestoreFiles,
  parts: readonly { size: number }[],
  free = async () => {
    const { bavail, bsize } = await statfs(files.root);
    return bavail * bsize;
  },
): Promise<void> {
  const all = parts.reduce((sum, p) => sum + p.size, 0);
  const largest = parts.reduce((most, p) => Math.max(most, p.size), 0);
  if ((await free()) - all - largest < DISK_FLOOR)
    throw new XinuError('disk_low', 'there is no room for this backup');
}

function someOf<T>(all: readonly T[], count: number): T[] {
  const left = [...all];
  return Array.from({ length: Math.min(count, all.length) }, () => {
    const [one] = left.splice(randomInt(left.length), 1);
    return one as T;
  });
}

function writeNew(path: string, text: string): void {
  try {
    rmSync(path, { force: true });
    writeFileSync(path, text, { flag: 'wx', mode: 0o600, flush: true });
  } catch (e) {
    throw diskError(e);
  }
}

/** On the volume of the data a copy shares its bytes with the file until one of them changes. */
function clone(from: string, to: string): void {
  try {
    copyFileSync(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    const file = openSync(to, 'r+');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  } catch (e) {
    throw diskError(e);
  }
}
