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
import { join } from 'node:path';
import { readHolder } from '../backup/claim.ts';
import { reasonOf, trouble } from '../backup/destination.ts';
import { type BackupManifest, type Claim, damaged, isNewer } from '../backup/manifest.ts';
import type { SealedPlace, Worker } from '../backup/place.ts';
import { type Check, isUnreadable, manifestOf, opens, setsThere } from '../backup/service.ts';
import { FOR_UNDO, blobName, inOrder, inSet, readSetName } from '../backup/set.ts';
import type { CopyFacts } from '../backup/snapshot.ts';
import type { Whereabouts } from '../backup/whereabouts.ts';
import { flushFolder } from '../bots/git/objects.ts';
import { DISK_FLOOR } from '../engine/disk.ts';
import { XinuError, diskError } from '../errors.ts';
import { readCopy } from '../ledger/copy.ts';
import { newestSchema, shippedMigrations } from '../store/migrate.ts';
import { HELD, copyFolder } from '../update/folders.ts';
import { isNewer as isNewerThan } from '../update/versions.ts';
import type { Found, LostFile, RestoreFiles } from './journal.ts';

/** The plain parts in `restore/staging/`. */
export const partsOf = (staging: string) => ({
  manifest: join(staging, 'manifest.json'),
  database: join(staging, 'db.sqlite'),
  pack: join(staging, 'home.pack'),
  home: join(staging, 'home'),
  blobs: join(staging, 'blobs'),
  ledger: join(staging, 'revocations.jsonl'),
  /** What the owner knows the lost files as, for Xinu Host: `Whereabouts[]`. */
  lost: join(staging, 'lost.json'),
  /** Of a snapshot: the folders that it holds, by name. */
  folders: join(staging, 'folders'),
});

/** What a set names, or a snapshot of this Mac. */
type Wanted = Pick<BackupManifest, 'epoch' | 'headSeq' | 'schemaVersion' | 'homeCommit' | 'auditHead'> & {
  blobs: string[];
  /** Files that were lost before the set was made. */
  lost: string[];
};
/** What is known before all of it is looked at. */
interface Fetched extends Pick<
  Found,
  'setAt' | 'ledgerN' | 'purges' | 'keys' | 'claimEpoch' | 'ledgerCopy' | 'lost'
> {
  wanted: Wanted;
  /** Opened, and right. */
  tried: string[];
  /** They lie in staging. The weekly test only reads them. */
  kept: boolean;
}

/**
 * Brings a set into staging, opened. What is there already with the right digest is kept (step `fetched`). A file of a
 * talk that does not open is noted and ends nothing: whether it goes on without is for the owner to say.
 */
export async function fetchSet(o: {
  place: SealedPlace;
  worker: Worker;
  set: string;
  files: RestoreFiles;
  /** Reads only these of the blobs and keeps none; without it all of them come. */
  sample?: (blobs: BackupManifest['blobs']) => BackupManifest['blobs'];
  free?: () => Promise<number>;
  isTest?: true;
  /** The version that restores. A test has none: it reads what this Mac has made itself. */
  version?: string;
}): Promise<void> {
  const { place, worker, set, files, version } = o;
  const parts = partsOf(files.staging);
  if (readSetName(set) === null) throw new XinuError('not_found', 'there is no such set');
  if (!(await place.to.stat()).present) throw trouble('destination_missing');
  if ((await place.checkFormat({ write: false })) === 'new')
    throw new XinuError('not_found', 'this folder holds no backup', { reason: 'no_backup' });
  const m = await manifestOf(place, set);
  if (version !== undefined) files.madeBy(isNewerThan(m.appVersion, version) ? m.appVersion : null);
  // Before anything large is fetched for nothing.
  if (m.schemaVersion > newestSchema()) isNewer();
  const { claim } = await readHolder(place);
  const copy = await ledgerOf(place, claim, o.isTest === true);
  mkdirSync(parts.blobs, { recursive: true, mode: 0o700 });
  const { sample } = o;
  const blobs = sample === undefined ? m.blobs : sample(m.blobs);
  // The owner may have tried another set before this one.
  const named = new Set(sample === undefined ? blobs.map((b) => b.plain) : []);
  for (const name of readdirSync(parts.blobs)) if (!named.has(name)) rmSync(join(parts.blobs, name));
  rmSync(parts.ledger, { force: true });
  // Of a try before this one, and made again after the fetching.
  rmSync(parts.home, { recursive: true, force: true });
  const placeOf = (f: BackupManifest['files'][number]): string =>
    f.name === 'db.age' ? parts.database : parts.pack;
  const here = await hereAlready(worker, [
    ...m.files.map((f) => ({ path: placeOf(f), sha256: f.plainSha256 })),
    ...blobs.map((b) => ({ path: join(parts.blobs, b.plain), sha256: b.plain })),
  ]);
  // Those of a sample are there one after the other, so the largest is all the room they take.
  const toFetch = [
    ...m.files.filter((f) => !here.has(placeOf(f))),
    ...(sample === undefined ? blobs.filter((b) => !here.has(join(parts.blobs, b.plain))) : []),
  ];
  await room(files, toFetch, [...m.files, ...blobs], o.free);

  for (const f of m.files) {
    const to = placeOf(f);
    if (here.has(to)) continue;
    const made = await place.getFile(inSet(set, f.name), to);
    if (made.sha256 !== f.sha256 || made.plainSha256 !== f.plainSha256 || made.size !== f.size)
      damaged(f.name === 'db.age' ? 'database' : 'history of the files');
  }
  const tried: string[] = [];
  const lost: LostFile[] = [];
  for (const b of blobs) {
    const to = join(parts.blobs, b.plain);
    if (!here.has(to)) {
      const how = await opens(place, b, to);
      if (how !== 'right') {
        rmSync(to, { force: true });
        lost.push({ plain: b.plain, stored: b.stored, ...(how === 'unread' ? { unread: true } : {}) });
        continue;
      }
    }
    if (sample !== undefined) rmSync(to, { force: true });
    tried.push(b.plain);
  }
  if (sample !== undefined) lost.push(...(await goneThere(place, m, lost)));
  if (copy !== null) writeNew(parts.ledger, copy.text);
  const { epoch, headSeq, schemaVersion, homeCommit, auditHead } = m;
  const fetched: Fetched = {
    ...{ setAt: m.at, ledgerN: m.ledgerN, purges: m.purges, claimEpoch: claim?.epoch ?? 0 },
    keys: [...new Set([...(copy?.keys ?? []), m.identityPub])],
    ledgerCopy: copy === null ? 'missing' : 'ok',
    wanted: {
      ...{ epoch, headSeq, schemaVersion, homeCommit, auditHead },
      ...{ blobs: m.blobs.map((b) => b.plain), lost: (m.lost ?? []).map((l) => l.plain) },
    },
    ...{ tried, lost, kept: sample === undefined },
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
  const facts = await worker.do('clean', { path: parts.database, keeps: FOR_UNDO });
  if (hasUnknown(facts)) isNewer();
  for (const { sha256 } of facts.blobs) {
    const path = join(from.blobs, sha256);
    if (existsSync(path)) clone(path, join(parts.blobs, sha256));
  }
  const blobs = facts.blobs.map((b) => b.sha256);
  const gone = blobs.filter((name) => !existsSync(join(parts.blobs, name)));
  const { epoch, headSeq, schemaVersion, auditHead, ledgerN } = facts;
  const homeCommit = facts.homeCommit ?? damaged('database');
  const { at, folders = [] } = JSON.parse(readFileSync(from.about, 'utf8')) as {
    at: number;
    folders?: string[];
  };
  if (folders.length > 0) mkdirSync(parts.folders, { mode: 0o700 });
  for (const name of folders.filter((f) => f in HELD))
    await copyFolder(join(from.folders, name), join(parts.folders, name));
  const fetched: Fetched = {
    ...{ setAt: at, ledgerN, purges: null, keys: [], ledgerCopy: 'ok' },
    claimEpoch: await o.claimed(),
    wanted: { epoch, headSeq, schemaVersion, homeCommit, auditHead, blobs, lost: [] },
    ...{ tried: blobs.filter((name) => !gone.includes(name)), kept: true },
    lost: gone.map((plain) => ({ plain, stored: null })),
  };
  writeNew(parts.manifest, JSON.stringify(fetched));
  flushFolder(parts.blobs);
  flushFolder(files.staging);
}

/** The start would refuse it, after everything is in its place. */
function hasUnknown({ migrations }: CopyFacts): boolean {
  const known = new Set(shippedMigrations().map((m) => m.version));
  return migrations.some((version) => !known.has(version));
}

/** What L33 leaves before an update. `about`: `{at}`. */
export const snapshotOf = (root: string, name = 'snapshot') => {
  const at = join(root, 'previous', name);
  return {
    ...{ database: join(at, 'xinu.db'), pack: join(at, 'home.pack'), blobs: join(at, 'blobs') },
    ...{ about: join(at, 'snapshot.json'), folders: join(at, 'folders'), rules: join(at, 'rules') },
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
  if (hasUnknown(facts)) isNewer();
  const named = new Set([...wanted.blobs, ...wanted.lost]);
  if (facts.blobs.length !== named.size || facts.blobs.some((b) => !named.has(b.sha256)))
    throw trouble('blob_missing');
  const lost = [...f.lost];
  for (const sha256 of f.kept ? f.tried : []) {
    const path = join(parts.blobs, sha256);
    if ((await worker.do('digest', { path })) === sha256) continue;
    rmSync(path, { force: true });
    lost.push({ plain: sha256, stored: null });
  }
  const gone = new Set(lost.map((l) => l.plain));
  const opened = f.tried.filter((name) => !gone.has(name));
  // What the set never had is no fault of the set. A test does not fail for it, and a restore says it all the same.
  const before = wanted.lost;
  const lacks = [...gone, ...before];
  const names: Whereabouts[] =
    lacks.length === 0 ? [] : await worker.do('whereabouts', { path: parts.database, files: lacks });
  // Xinu Host says which of them another try may bring.
  const unread = new Set(lost.flatMap((l) => (l.unread === true ? [l.plain] : [])));
  const said = names.map((one) => (unread.has(one.sha256) ? { ...one, unread: true as const } : one));
  writeNew(parts.lost, JSON.stringify(said));
  rmSync(parts.home, { recursive: true, force: true });
  await worker.do('unpack', { pack: parts.pack, to: parts.home, commit: wanted.homeCommit });
  const database = (await worker.do('digest', { path: parts.database })) ?? damaged('database');
  flushFolder(files.staging);
  const checks: Check[] = [
    ...['seal', 'database', 'audit', 'home'].map((name) => ({ name, ok: true })),
    {
      ...{ name: 'blobs', ok: gone.size === 0 },
      detail: `${opened.length} of ${wanted.blobs.length} opened${before.length === 0 ? '' : `, ${before.length} lost before it was made`}`,
    },
    f.ledgerCopy === 'ok'
      ? { name: 'ledger', ok: true }
      : { name: 'ledger', ok: false, detail: 'there is no copy of the ledger' },
  ];
  const { setAt, ledgerN, purges, keys, claimEpoch, ledgerCopy } = f;
  return {
    ...{ v: 1, setAt, ledgerN, purges, keys, claimEpoch, ledgerCopy, checks, database, lost },
    ...{ lostBefore: before, letGo: facts.letGo.filter((name) => before.includes(name)) },
    ...{ epoch: wanted.epoch, auditHead: wanted.auditHead, homeCommit: wanted.homeCommit },
    ...{ blobs: wanted.blobs.filter((name) => !gone.has(name)), opened, kept: f.kept },
  };
}

/**
 * The ledger as it lies there; null when there is none, none that can be opened, or one that ends before what the claim
 * or any set there has known (rule 23): a folder that went back in time holds a ledger that is right in itself
 * and lacks the end. Nor does one count that the claim says may lack a line. When the newest set does not say what it has known, nobody can tell, and it counts as lacking too.
 */
async function ledgerOf(
  place: SealedPlace,
  claim: Claim | null,
  isTest: boolean,
): Promise<{ keys: string[]; text: string } | null> {
  // A test asks whether the set is as it was written, and not what the devices know.
  if (claim?.lacks === true && !isTest) return null;
  try {
    const text = await place.getText('ledger.age');
    if (text === null) return null;
    const { keys, lines } = readCopy(text);
    const head = lines.at(-1)?.n ?? 0;
    const has = new Set(lines.flatMap((l) => (l.kind === 'purge' ? [l.tombstoneId] : [])));
    const sets = await manifestsAt(place);
    if (sets === null || (claim?.ledger ?? 0) > head) return null;
    for (const m of sets) if (m.ledgerN > head || m.purges.some((id) => !has.has(id))) return null;
    return { keys, text: text.slice(text.indexOf('\n') + 1) };
  } catch (e) {
    // One that the disk refuses would hold up every restore. Without the ledger more is asked of the devices, and nothing
    // that was removed comes back.
    if (!isTest && reasonOf(e) === 'destination_unreadable') return null;
    if (['set_damaged', 'set_forged'].includes(reasonOf(e) ?? '')) return null;
    throw e;
  }
}

/** Every manifest there that this program can read; null when it cannot read the newest. */
async function manifestsAt(place: SealedPlace): Promise<BackupManifest[] | null> {
  const sets = [...(await setsThere(place.to))].flatMap(([set, files]) =>
    files.has('manifest.age') ? (readSetName(set) ?? []) : [],
  );
  const newest = sets.toSorted(inOrder).at(-1);
  const found: BackupManifest[] = [];
  for (const { name } of sets) {
    try {
      found.push(await manifestOf(place, name));
    } catch (e) {
      if (!isUnreadable(e)) throw e;
      if (name === newest?.name) return null;
    }
  }
  return found;
}

/** The weekly test opens some of the files and looks at the others by name and size. */
async function goneThere(
  place: SealedPlace,
  m: BackupManifest,
  known: readonly LostFile[],
): Promise<LostFile[]> {
  const there = new Map((await place.to.list('blobs/')).map((f) => [f.name, f.size]));
  return m.blobs
    .filter((b) => there.get(blobName(b.stored)) !== b.size && !known.some((l) => l.plain === b.plain))
    .map((b) => ({ plain: b.plain, stored: b.stored }));
}

/** Those of these files that a try before this one has fetched. What else lies in their places goes, and takes no room. */
async function hereAlready(
  worker: Worker,
  files: readonly { path: string; sha256: string }[],
): Promise<Set<string>> {
  const here = new Set<string>();
  for (const { path, sha256 } of files) {
    const digest = await worker.do('digest', { path });
    if (digest === sha256) here.add(path);
    else if (digest !== null) rmSync(path, { force: true });
  }
  return here;
}

/**
 * Whether there is room for these parts, which are still to be fetched. `all` of the set: each is on this disk twice for a
 * moment, sealed and opened, and the largest must fit so.
 */
async function room(
  files: RestoreFiles,
  parts: readonly { size: number }[],
  all: readonly { size: number }[],
  free = async () => {
    const { bavail, bsize } = await statfs(files.root);
    return bavail * bsize;
  },
): Promise<void> {
  const sum = parts.reduce((so, p) => so + p.size, 0);
  const largest = all.reduce((most, p) => Math.max(most, p.size), 0);
  if ((await free()) - sum - 2 * largest < DISK_FLOOR)
    throw new XinuError('disk_low', 'there is no room for this backup');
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
