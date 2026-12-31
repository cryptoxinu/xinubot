import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { stat, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { flushFolder } from '../bots/git/objects.ts';
import type { HomeRepo } from '../bots/home-repo.ts';
import { DISK_FLOOR } from '../engine/disk.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError, diskError } from '../errors.ts';
import type { IdentityKey } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { BlobStore } from '../store/blobs.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Store, Tx } from '../store/index.ts';
import { claimPlace, installIdIn, metaOf, noteLedger, noteTwin, putMeta } from './claim.ts';
import { type Destination, type Stored, reasonOf, trouble } from './destination.ts';
import { DUE_MS, tellOnce } from './health.ts';
import { BackupIndex, type IndexedSet } from './index.ts';
import { type Shown, markLost, shownIn } from './let-go.ts';
import {
  keepsDone,
  letGoFiles,
  noteExportPub,
  noteKeepsDone,
  noteLetGo,
  notePutBack,
  noteRepair,
  noteRemovesNothing,
  noteUnfinished,
  putBackSince,
  removesNothing,
  unfinishedSets,
} from './known.ts';
import { type BackupManifest, type Kept, type Reason, damaged, readKept, readManifest } from './manifest.ts';
import { SealedPlace, emptyFolders, removeFolders } from './place.ts';
import type { KeyBundle } from './recovery-key.ts';
import { type KnownSet, type PurgeLine, isStale, staleBy, toRemove } from './retention.ts';
import {
  type SetName,
  SET_FILES,
  blobName,
  inOrder,
  inSet,
  readSetName,
  requireStoredName,
  setName,
} from './set.ts';
import type { SealedFile } from './seal.ts';
import type { CopyFacts } from './snapshot.ts';
import type { Whereabouts } from './whereabouts.ts';
import { WorkerLink } from './worker-link.ts';

const STEPS = [
  ...['snapshot', 'home_pack', 'blob_put', 'put_back', 'db_put', 'manifest_put', 'verify', 'mend', 'prune'],
] as const;
FAULT: defineFaultPoints(
  'backup',
  STEPS.flatMap((s) => [`before_${s}`, `after_${s}`]),
);

/** What a full destination must have left beside the new files. */
const SPARE = 64 * 1024 * 1024;
const SNAPSHOT_MS = 15 * 60 * 1000;
const PARTIAL_MS = 24 * 60 * 60 * 1000;
/** So many sets whose runs did not end well lie there at most, whole or half. */
export const UNFINISHED_MAX = 3;
/** So many new blobs go before the index is written again. */
const INDEX_EVERY = 100;
/** At least so many files are opened by the weekly test. */
const READ_WEEKLY = 20;
/** In so many weeks each file has had its turn: 90 days with one test missed. */
const WEEKS_FOR_ALL = 11;
/** `meta`: the newest set of this Mac, and the one that it is about to finish. */
export const WROTE = 'backup_wrote';
/** After so many times in vain the owner is asked to help with a file that is good at the destination. */
const TRIES = 2;
/** What sealing adds: 16 bytes for each 64 KB, and a head. */
const sealedSize = (plain: number): number => plain + 16 * (Math.ceil(plain / 65_536) + 1) + 1024;

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}
export interface RunResult {
  set: string;
  bytes: number;
  ms: number;
  /** It sent files again that were damaged at the destination. */
  mended: boolean;
}

/** What a run needs of the ledger. Without one, nothing was ever purged. */
export interface LedgerSide {
  /** All purges, in order. */
  purges(): PurgeLine[];
  /** The number of the newest line. */
  head(): number;
  /** Whether it may lack lines that only the owner's devices know: after a restore without a ledger, until all are heard. */
  lacks(): boolean;
  /** Joins the ledger here with the one at the destination, which then holds both, up to the line of this number. */
  exchange(place: SealedPlace): Promise<number>;
}

export interface ServiceParts {
  clock: Clock;
  log: Logger;
  dir: DataDir;
  /** The version of Xinu Host. The daemon has no other one: they are one release. */
  version: () => string;
  store: () => Store;
  blobs: () => BlobStore;
  /** `home/` belongs to the bots, and has its history once they have started. Throws while they are off. */
  home: () => HomeRepo | Promise<HomeRepo>;
  identity: () => IdentityKey;
  audit: () => AuditSink;
  ledger: () => LedgerSide | null;
  destination: () => Destination | null;
  /** The same before the owner's key is here, for a copy of theirs that comes back (R-725). */
  chosen?: () => Destination;
  key: () => Promise<KeyBundle>;
  /** Free on the volume of the data. */
  free?: () => Promise<number>;
  /** The sets that a restore began from a short while ago (rule 16). */
  held?: () => readonly string[];
  /** Another Mac has taken over: nothing more is written there. */
  superseded: () => Promise<void>;
  /** A second copy of this installation was turned away there at this time. */
  twin?: (at: number) => void;
}
/** Files that are damaged on this Mac. */
export interface FilesHere {
  /** A run has looked at all of them, a test only at some. */
  ofRun: boolean;
  /** Nobody has a good copy: the newest set goes without them. What the owner has let go is not among them. */
  lost: Whereabouts[];
  /** The copy at the destination is good, and could not be put back twice. `since`: the oldest set that surely has it. */
  toPutBack: (Whereabouts & { since: number })[];
}
/** What the test of a set came upon. */
export interface Tried {
  set: string;
  /** Files that were opened and are right, by their names in `blobs/`. */
  opened: string[];
  /** Files that are gone or do not open, by their names at the destination. */
  bad: string[];
  /** The same, for files that the disk would not read just now. Nothing is known of them. */
  unread: string[];
  /** Its manifest, database or history cannot be read. */
  broken: boolean;
}

interface Run {
  place: SealedPlace;
  worker: WorkerLink;
  key: KeyBundle;
  signal: AbortSignal;
  running: Running;
  installId: string;
  epoch: number;
}
/** What a test of a set works with. */
export interface Trial {
  place: SealedPlace;
  worker: WorkerLink;
  signal: AbortSignal;
  /** The part of these files that a weekly test opens: those that were read longest ago. */
  choose(blobs: BackupManifest['blobs']): BackupManifest['blobs'];
  /** Marks what was found, before the folder is emptied. `database`: one that nobody has open. */
  noted(tried: Tried, database?: string): Promise<void>;
  /** Empty, and emptied again after it. */
  folder: string;
  /** What else works in the folder, and must have ended before it is emptied. */
  endsWith(end: () => Promise<unknown>): void;
}
/** The place of the backups under a key that is not in force yet. */
export interface Beside {
  place: SealedPlace;
  worker: WorkerLink;
}
interface Running {
  abort: AbortController;
  ends: (() => Promise<unknown>)[];
  /** Resolves when no plain copy is left. */
  wiped: PromiseWithResolvers<void>;
  /** The copy of the database that is being made. */
  copying: Promise<unknown>;
}
/** What the export of the owner works with (E6). */
export interface Aside {
  worker: WorkerLink;
  signal: AbortSignal;
  /** A cleaned copy of the database, as a set has it. */
  copyInto(path: string): Promise<CopyFacts>;
  /** Ends it, as a purge does. */
  end(): void;
}
interface Published {
  manifest: BackupManifest;
  bytes: number;
}

/** Makes the sets, reads them back and removes the ones that are not needed any more (rules 1 to 16 and 21). */
export class BackupRunner {
  readonly #p: ServiceParts;
  /** One thing at a time works with the destination and in `backup/`. */
  #turn: Promise<unknown> = Promise.resolve();
  #running: Running | null = null;
  /** What works here without the destination. */
  readonly #aside = new Set<Running>();
  /** The copies of the ledger that are under way or wait their turn. */
  readonly #copies = new Set<Running>();
  #isClosed = false;
  #index: BackupIndex | null = null;
  /** Of the last run or test, by name. What the database calls them is asked while its copy is there. */
  #here: FilesHere | null = null;

  constructor(p: ServiceParts) {
    this.#p = p;
  }

  get running(): boolean {
    return this.#running !== null;
  }
  get #backup(): string {
    return join(this.#p.dir.root, 'backup');
  }

  /**
   * Does `fn` with the key and a thread, after what is under way with the destination, and leaves `backup/` empty
   * whatever happens. Only one run or test is taken at a time; a copy of the ledger waits its turn.
   */
  async #alone<T>(kind: 'run' | 'copy', fn: (r: Run) => Promise<T>, other?: KeyBundle): Promise<T> {
    if (this.#isClosed) throw trouble('stopped');
    if (kind === 'run' && this.#running !== null) throw trouble('busy');
    const worker = new WorkerLink();
    // Until its turn comes, what lies there is of the one before it.
    let hasTurn = false;
    const running = this.#begun(worker, () => {
      if (hasTurn) removeFolders(this.#backup);
    });
    const { abort, wiped } = running;
    const work = this.#turn.then(async () => {
      hasTurn = true;
      try {
        return await this.#with(worker, running, fn, other);
      } catch (e) {
        throw abort.signal.aborted ? trouble('stopped') : diskError(e);
      } finally {
        await worker.end();
        // A destination that hung may end this long after the stop, when nobody works in the data folder any more.
        if (existsSync(this.#backup)) emptyFolders(this.#backup);
      }
    });
    if (kind === 'run') this.#running = running;
    else this.#copies.add(running);
    this.#turn = work
      .catch(() => undefined)
      .finally(() => {
        wiped.resolve();
        this.#copies.delete(running);
        if (this.#running === running) this.#running = null;
      });
    return work;
  }

  /** The plain copies go first and at once. What is on its way to the destination is sealed, and is taken back after it. */
  #begun(worker: WorkerLink, empty: () => void): Running {
    const running: Running = {
      ...{ abort: new AbortController(), ends: [], wiped: Promise.withResolvers<void>() },
      copying: Promise.resolve(),
    };
    running.abort.signal.addEventListener('abort', () => {
      const { ends, copying, wiped } = running;
      void Promise.allSettled([worker.end(), copying, ...ends.map((end) => end())]).then(() => {
        empty();
        wiped.resolve();
      });
    });
    return running;
  }

  /**
   * Work with a plain copy in a folder of its own, which is gone afterwards whatever happens. It needs no destination and
   * no key, and ends as a run does when something is purged. `waits`: it takes its turn, so that no backup is made
   * beside it; else it begins at once.
   */
  aside<T>(o: { folder: string; waits: boolean }, fn: (a: Aside) => Promise<T>): Promise<T> {
    if (this.#isClosed) return Promise.reject(trouble('stopped'));
    const worker = new WorkerLink();
    const empty = (): void => rmSync(o.folder, { recursive: true, force: true });
    const running = this.#begun(worker, empty);
    const { signal } = running.abort;
    this.#aside.add(running);
    const work = (o.waits ? this.#turn : Promise.resolve()).then(async () => {
      try {
        goOn(signal);
        empty();
        mkdirSync(o.folder, { recursive: true, mode: 0o700 });
        return await fn({
          ...{ worker, signal, end: () => running.abort.abort() },
          copyInto: (path) => this.#copyInto(path, worker, running),
        });
      } catch (e) {
        throw signal.aborted ? trouble('stopped') : diskError(e);
      } finally {
        await worker.end();
        empty();
        this.#aside.delete(running);
        running.wiped.resolve();
      }
    });
    if (o.waits) this.#turn = work.catch(() => undefined);
    return work;
  }

  async #with<T>(
    worker: WorkerLink,
    running: Running,
    fn: (r: Run) => Promise<T>,
    other?: KeyBundle,
  ): Promise<T> {
    const { signal } = running.abort;
    const to = other === undefined ? this.#p.destination() : (this.#p.chosen?.() ?? null);
    if (to === null) throw trouble('not_configured');
    goOn(signal);
    const key = other ?? (await this.#p.key());
    goOn(signal);
    emptyFolders(this.#backup);
    const { clock, store } = this.#p;
    const installId = store().tx((t) => {
      if (other === undefined) noteExportPub(t, key.exportPub ?? null, clock.now());
      return installIdIn(t, clock.now());
    });
    const place = new SealedPlace({ to, worker, key, backup: this.#backup, signal });
    return fn({ place, worker, key, signal, running, installId, epoch: store().head().epoch });
  }

  /**
   * Ends a run or a test, and what works aside. When it resolves, no plain copy is left and none is made any more; the files of a half set go
   * from the destination after what is on its way there has ended.
   */
  async stop(): Promise<void> {
    const all = [...(this.#running === null ? [] : [this.#running]), ...this.#aside];
    for (const { abort } of all) abort.abort();
    await Promise.all(all.map(({ wiped }) => wiped.promise));
  }
  /**
   * Of the end of the program, which waits for no disk: the copies of the ledger end too, and nothing begins any more. When it
   * resolves, `backup/` is empty and stays so. A line that did not get out goes with the first copy of the next start.
   */
  async close(): Promise<void> {
    this.#isClosed = true;
    const copies = [...this.#copies];
    for (const { abort } of copies) abort.abort();
    await Promise.all([this.stop(), ...copies.map(({ wiped }) => wiped.promise)]);
  }
  /** When nothing works with the destination any more. */
  async idle(): Promise<void> {
    await this.#turn;
  }

  /** Of the ledger by itself. */
  copyLedger(): Promise<void> {
    return this.#alone('copy', async (r) => {
      await this.#enter(r);
      await this.#exchange(r);
    });
  }

  async #exchange({ place, installId }: Run): Promise<void> {
    const ledger = this.#p.ledger();
    if (ledger === null) return;
    const head = await ledger.exchange(place);
    await noteLedger(place, installId, { head, lacks: ledger.lacks() });
  }

  /** Lends the place, a thread and an empty folder for the test of a set. It ends as a run does when something is purged. */
  lend<T>(fn: (t: Trial) => Promise<T>): Promise<T> {
    return this.#alone('run', (r) => {
      const { place, worker, signal, running } = r;
      return fn({
        ...{ place, worker, signal, folder: join(this.#backup, 'staging') },
        choose: (blobs) => this.#longestAgo(blobs),
        noted: (tried, database) => this.#noted(r, tried, database),
        endsWith: (end) => void running.ends.push(end),
      });
    });
  }

  /**
   * The sealed files of the newest set that is whole, with those that every set needs beside it. Null: there is none.
   * What lies there is not opened but for the manifest, which says what belongs to the set.
   */
  carries(): Promise<{ set: string; files: (Stored & { name: string })[] } | null> {
    return this.#alone('copy', async (r) => {
      const set = this.newestGood()?.name;
      if (set === undefined) return null;
      const m = await manifestOf(r.place, set);
      const beside = [
        'format.json',
        'claim.age',
        'ledger.age',
        inSet(set, 'manifest.age'),
        inSet(set, 'kept.age'),
      ];
      const files: (Stored & { name: string })[] = [];
      for (const name of beside) {
        const path = join(this.#backup, 'staging', 'beside');
        const got = await r.place.raw(name, path);
        rmSync(path, { force: true });
        if (got !== null) files.push({ name, size: got.size, sha256: got.sha256 });
      }
      files.push(
        ...m.files.map(({ name, size, sha256 }) => ({ name: inSet(set, name), size, sha256 })),
        ...m.blobs.map(({ stored, size }) => ({ name: blobName(stored), size, sha256: stored })),
      );
      return { set, files };
    });
  }
  /** One of them, sealed, under a path of the caller's in the data folder. Null: it is there no more. */
  carry(name: string, to: string): Promise<Stored | null> {
    return this.#alone('copy', (r) => r.place.raw(requireStoredName(name), to));
  }

  /** For a copy that comes back (R-725): reads what lies there under its key, and takes its turn like a copy of the ledger. */
  beside<T>(key: KeyBundle, fn: (b: Beside) => Promise<T>): Promise<T> {
    return this.#alone('copy', ({ place, worker }) => fn({ place, worker }), key);
  }

  run(reason: Reason): Promise<RunResult> {
    return this.#alone('run', async (r) => {
      const { clock, log } = this.#p;
      const began = clock.elapsed();
      await this.#roomHere();
      await this.#p.home();
      await this.#enter(r);
      await this.#exchange(r);
      goOn(r.signal);
      const index = await this.#indexOf(r);
      const { manifest, bytes } =
        (await this.#leftOver(r, reason, index)) ?? (await this.#publishTwice(r, reason, index));
      const mended = await this.#mend(r, index);
      await this.#prune(r, index, manifest.set);
      // From here to the end nothing waits: a new key that ended this run finds no trace of it.
      goOn(r.signal);
      this.#markGood(manifest, bytes);
      const ms = Math.round(clock.elapsed() - began);
      log.info('backup.done', { set: manifest.set, reason, bytes, ms, blobs: manifest.blobs.length });
      return { set: manifest.set, bytes, ms, mended };
    });
  }

  /** The place is there, is under our key and ours to write to. */
  async #enter(r: Run): Promise<void> {
    const { place, installId, epoch } = r;
    if (!(await place.to.stat()).present) throw trouble('destination_missing');
    await place.checkFormat({ write: true });
    const { clock, store } = this.#p;
    const wrote = store().readTx((t) => metaOf(t, WROTE));
    const me = { installId, epoch, lacks: this.#p.ledger()?.lacks() ?? false };
    const { is, twin } = await claimPlace(place, me, clock.now(), wrote === null);
    if (is === 'taken') {
      await this.#p.superseded();
      throw trouble('superseded');
    }
    if (wrote !== null && (await this.#hasTwin(r, wrote))) {
      await noteTwin(place, { installId, epoch }, clock.now());
      throw trouble('second_copy');
    }
    if (twin !== null) this.#p.twin?.(twin);
  }

  /**
   * Whether a second copy of this very data folder has made a set there: one under our id and epoch that is newer than
   * the last of ours. Until the owner chooses the place again, only one of the two goes on.
   */
  async #hasTwin({ place, installId, epoch }: Run, wrote: string): Promise<boolean> {
    const ours = (JSON.parse(wrote) as string[]).flatMap((name) => readSetName(name) ?? []);
    const last = ours.toSorted(inOrder).at(-1);
    for (const [name, files] of await setsThere(place.to)) {
      const s = readSetName(name);
      if (s?.epoch !== epoch || !files.has('manifest.age') || ours.some((o) => o.name === name)) continue;
      if (last !== undefined && inOrder(s, last) < 0) continue;
      try {
        if ((await manifestOf(place, name)).installId === installId) return true;
      } catch (e) {
        if (!isUnreadable(e)) throw e;
      }
    }
    return false;
  }

  #free(): Promise<number> {
    return (this.#p.free ?? (() => freeAt(this.#p.dir.root)))();
  }
  async #roomHere(): Promise<void> {
    const { size } = statSync(this.#p.dir.database);
    if ((await this.#free()) - 2 * size < DISK_FLOOR)
      throw new XinuError('disk_low', 'there is no room for a copy of the database');
  }
  /** Of a file that comes back: sealed first, and then opened. */
  async #roomFor(size: number): Promise<void> {
    if ((await this.#free()) - 2 * size < DISK_FLOOR)
      throw new XinuError('disk_low', 'there is no room for a file of the backup');
  }

  // -- What lies there

  /** The index agrees with the destination afterwards: what is gone there is gone here, and what is new is read. */
  async #indexOf(r: Run): Promise<BackupIndex> {
    const { root } = this.#p.dir;
    const index = BackupIndex.read(root, r.key.fingerprint) ?? BackupIndex.empty(root, r.key.fingerprint);
    const there = new Map((await r.place.to.list('blobs/')).map((f) => [f.name, f.size]));
    const isThere = (b: { stored: string; size: number }): boolean =>
      there.get(blobName(b.stored)) === b.size;
    const sets = await setsThere(r.place.to);
    const newest = knownSets(index).sort(inOrder).at(-1);
    const lost = newest === undefined ? [] : (index.sets.get(newest.name)?.lost ?? []);
    for (const name of index.sets.keys())
      if (sets.get(name)?.has('manifest.age') !== true) {
        await this.#mustBeGone(r, name);
        index.dropped(name);
      }
    index.missing([...index.blobs.values()], isThere);
    for (const [name, files] of sets) {
      if (index.sets.has(name) || !files.has('manifest.age')) continue;
      const found = await this.#readSet(r, index, name, files);
      index.missing(found.blobs, isThere);
      for (const b of found.blobs)
        if (!index.isBad(b.stored) && !index.blobs.has(b.plain))
          index.blobs.set(b.plain, { stored: b.stored, size: b.size, read: 0 });
      index.named(name, found.set, found.blobs);
    }
    // What nobody had a good copy of may have one here: another disk, or the old one again.
    for (const sha256 of [...lost, ...this.#p.store().readTx(letGoFiles)])
      if (index.blobs.has(sha256) && !index.here.has(sha256)) index.here.set(sha256, 0);
    await this.#mark(r, index);
    index.save();
    this.#index = index;
    return index;
  }

  /** A set that no index knew: after a crash, or on another Mac. One that cannot be read is not good and holds a place. */
  async #readSet(
    r: Run,
    index: BackupIndex,
    name: string,
    files: ReadonlyMap<string, number>,
  ): Promise<{ set: IndexedSet; blobs: BackupManifest['blobs'] }> {
    try {
      const m = await this.#manifest(r, index, name);
      const kept = files.has('kept.age') ? await this.#keptAs(r, index, name) : null;
      const whole = m.files.every((f) => files.get(f.name) === f.size);
      return { set: { ...factsOf(m), kept, whole }, blobs: m.blobs };
    } catch (e) {
      if (!isUnreadable(e)) throw e;
      return {
        set: { purges: [], installId: '', kept: null, whole: false, bad: [], lost: [] },
        blobs: [],
      };
    }
  }

  /**
   * The manifest of a set that is listed there. One that the disk refuses ends what is under way, as nobody knows what
   * it names. When that goes on for days, while the disk gives all other files, the set counts as damaged.
   */
  #manifest(r: Run, index: BackupIndex, set: string): Promise<BackupManifest> {
    const read = (): Promise<BackupManifest> => manifestOf(r.place, set);
    return this.#patiently(index, inSet(set, 'manifest.age'), read, () => damaged('manifest'));
  }
  /** The purges in spite of which the owner keeps it, as the mark there says. The same holds when the disk refuses that. */
  #keptAs(r: Run, index: BackupIndex, set: string): Promise<string[] | null> {
    return this.#patiently(
      index,
      inSet(set, 'kept.age'),
      () => keptOf(r.place, set),
      () => null,
    );
  }
  async #patiently<T>(index: BackupIndex, name: string, read: () => Promise<T>, over: () => T): Promise<T> {
    try {
      const found = await read();
      index.gave(name);
      return found;
    } catch (e) {
      if (reasonOf(e) !== 'destination_unreadable') throw e;
      const isOver = index.refused(name, this.#p.clock.now());
      index.save();
      if (isOver) return over();
      throw e;
    }
  }

  /**
   * What the owner keeps, before anything is chosen to go. The mark at the destination counts and not the index, as a
   * crash can have come between the two. A purge that was signed with `keepOldSets` marks the sets from before it here,
   * once: after that it is the owner's word on each set that counts. Which sets those are their manifests say, and no
   * clock: the time in a name can lie after the purge.
   */
  async #marks(r: Run, index: BackupIndex): Promise<void> {
    const there = await setsThere(r.place.to);
    for (const [name, s] of index.sets)
      s.kept = there.get(name)?.has('kept.age') === true ? await this.#keptAs(r, index, name) : null;
    index.save();
    const keeps = this.#purges().filter((p) => p.keep === true);
    if (keeps.length === 0) return;
    for (const s of knownSets(index)) {
      if (index.sets.get(s.name)?.installId === '') continue;
      const its = keeps.filter((p) => !s.purges.includes(p.id)).map((p) => p.id);
      if (its.length > 0) await this.#keepIn(r, index, s.name, [...new Set([...(s.kept ?? []), ...its])]);
    }
    const { store, clock } = this.#p;
    store().tx((t) => noteKeepsDone(t, [...keepsDone(t), ...keeps.map((p) => p.id)], clock.now()));
  }
  async #keepIn(r: Run, index: BackupIndex, set: string, purges: string[]): Promise<void> {
    await r.place.putText(inSet(set, 'kept.age'), JSON.stringify({ v: 1, set, purges } satisfies Kept));
    const known = index.sets.get(set);
    if (known !== undefined) known.kept = purges;
    index.save();
  }

  /** A listing without a set that was there is not taken at its word: the set itself is asked for. */
  async #mustBeGone({ place }: Run, set: string): Promise<void> {
    try {
      await manifestOf(place, set);
    } catch (e) {
      if (reasonOf(e) === 'file_missing') return;
      if (!isUnreadable(e)) throw e;
    }
    throw trouble('destination_unreadable');
  }

  /** Each set says how many of its files cannot be opened. */
  async #mark(r: Run, index: BackupIndex): Promise<void> {
    if (index.bad.size + index.gone.size === 0) return;
    for (const [name, s] of index.sets) {
      try {
        s.bad = index.badIn(await this.#manifest(r, index, name));
      } catch (e) {
        if (!isUnreadable(e)) throw e;
        s.whole = false;
      }
    }
  }

  /**
   * After a new set, which has sent again what was damaged there and is still here: the older sets that named the damaged
   * files name the new ones, and are good again.
   */
  async #mend(r: Run, index: BackupIndex): Promise<boolean> {
    let mended = false;
    FAULT: await faultAt('before_mend');
    for (const [name, s] of index.sets) {
      if (s.bad.length === 0 || !s.whole) continue;
      const m = await this.#manifest(r, index, name);
      const blobs = m.blobs.map((b) => {
        const now = index.blobs.get(b.plain);
        return index.isBad(b.stored) && now !== undefined
          ? { plain: b.plain, stored: now.stored, size: now.size }
          : b;
      });
      const next: BackupManifest = { ...m, blobs };
      const bad = index.badIn(next);
      if (bad.length === s.bad.length) continue;
      goOn(r.signal);
      await r.place.putText(inSet(name, 'manifest.age'), JSON.stringify(next));
      s.bad = bad;
      index.save();
      mended = true;
    }
    FAULT: await faultAt('after_mend');
    return mended;
  }

  /** For the weekly test. What was never read comes first, and so does what was read in the future. */
  #longestAgo(blobs: BackupManifest['blobs']): BackupManifest['blobs'] {
    const now = this.#p.clock.now();
    const read = (plain: string): number => {
      const at = this.#cached()?.blobs.get(plain)?.read ?? 0;
      return at > now ? 0 : at;
    };
    const count = Math.max(READ_WEEKLY, Math.ceil(blobs.length / WEEKS_FOR_ALL));
    return blobs.toSorted((a, b) => read(a.plain) - read(b.plain)).slice(0, count);
  }

  /** What a test came upon, and whether the files that it opened are as good on this Mac. */
  async #noted(r: Run, tried: Tried, database?: string): Promise<void> {
    const index = this.#cached();
    const set = index?.sets.get(tried.set);
    if (index === null) return;
    if (set !== undefined && tried.broken) set.whole = false;
    const now = this.#p.clock.now();
    const refused = tried.unread.filter((stored) => index.refused(blobName(stored), now));
    index.spoiled([...tried.bad, ...refused]);
    await this.#mark(r, index);
    for (const plain of tried.opened) {
      const b = index.blobs.get(plain);
      if (b === undefined) continue;
      b.read = now;
      index.gave(blobName(b.stored));
    }
    await this.#lookHere(r, index, tried.opened);
    if ((await this.#putBackHere(r, index)).length > 0) await this.#mark(r, index);
    index.save();
    if (database !== undefined) await this.#nameHere(r, index, null, database);
    if (tried.broken || tried.bad.length > 0)
      this.#audit({ did: 'damaged', set: tried.set, files: tried.bad.length + (tried.broken ? 1 : 0) });
  }

  // -- Files that are damaged on this Mac

  /** Looks at every file that a set has, by its size, and reads these ones and those that were damaged before. */
  async #lookHere(r: Run, index: BackupIndex, read: readonly string[]): Promise<void> {
    const files = this.#p
      .store()
      .readTx((t) => t.prepare('SELECT sha256, size FROM blobs WHERE refs > 0').all())
      .map((b) => ({ sha256: String(b['sha256']), size: Number(b['size']) }))
      .filter((b) => index.blobs.has(b.sha256));
    const again = [...read, ...index.here.keys()];
    const found = await r.worker.do('unsound', { dir: this.#p.dir.blobs, files, read: again });
    const before = new Map(index.here);
    index.here.clear();
    for (const sha256 of found) {
      // One whose transaction has just ended may still wait for its name.
      if (await isOpen(this.#p.blobs().open(sha256))) continue;
      index.here.set(sha256, before.get(sha256) ?? 0);
    }
  }
  /**
   * Its name is its digest, so code proves that the bytes are the right ones, and nobody is asked: the good copies from
   * the destination take the place of the damaged files. The answer names those whose copy there is bad as well.
   */
  async #putBackHere(r: Run, index: BackupIndex): Promise<string[]> {
    const { dir, store, clock, log } = this.#p;
    const [bad, back]: [string[], string[]] = [[], []];
    for (const [sha256, tries] of [...index.here]) {
      const at = index.blobs.get(sha256);
      if (at === undefined) continue;
      goOn(r.signal);
      const part = join(this.#backup, 'staging', 'file.part');
      try {
        rmSync(part, { force: true });
        await this.#roomFor(at.size);
        const how = await opens(r.place, { plain: sha256, ...at }, part);
        if (how === 'unread') throw trouble('destination_unreadable');
        if (how === 'damaged') {
          bad.push(sha256);
          index.spoiled([at.stored]);
          index.here.delete(sha256);
          continue;
        }
        goOn(r.signal);
        FAULT: await faultAt('before_put_back');
        if (store().readTx((t) => refsOf(t, sha256)) > 0) renameSync(part, join(dir.blobs, sha256));
        FAULT: await faultAt('after_put_back');
        index.here.delete(sha256);
        back.push(sha256);
      } catch (e) {
        goOn(r.signal);
        if (['destination_missing', 'destination_silent'].includes(reasonOf(e) ?? '')) throw e;
        index.here.set(sha256, tries + 1);
        log.error('backup.put_back', e);
      }
    }
    if (back.length > 0) {
      flushFolder(dir.blobs);
      const now = clock.now();
      store().tx((t) => {
        notePutBack(t, putBackSince(t) + back.length, now);
        this.#p.audit().append(t, { kind: 'backup', body: { did: 'put_back', files: back } });
        if (noteRepair(t, back, now)) tellOnce(t, 'disk_failing', now, now);
      });
    }
    await this.#foundAgain();
    return bad;
  }

  /** What the owner had let go and is good again, wherever it came from, stands in its talk as before. */
  async #foundAgain(): Promise<void> {
    const { store, clock, blobs } = this.#p;
    const past = store().readTx(letGoFiles);
    const again: string[] = [];
    for (const sha256 of past) if (await isOpen(blobs().open(sha256))) again.push(sha256);
    const gone = store().readTx((t) => past.filter((sha256) => refsOf(t, sha256) === 0));
    if (again.length + gone.length === 0) return;
    const shown = await this.#shown(again);
    store().tx((t) => {
      for (const s of shown) markLost(t, s, false);
      noteLetGo(
        t,
        letGoFiles(t).filter((f) => !again.includes(f) && !gone.includes(f)),
        clock.now(),
      );
      if (again.length > 0) {
        libraryChanged(t);
        this.#p.audit().append(t, { kind: 'backup', body: { did: 'found_again', files: again } });
      }
    });
  }

  /** The files that no backup has and that the owner has not let go. */
  #lost(): string[] {
    const newest = this.sets().at(-1);
    const lost = newest === undefined ? [] : (this.#cached()?.sets.get(newest.name)?.lost ?? []);
    if (lost.length === 0) return [];
    return this.#p.store().readTx((t) => {
      const past = letGoFiles(t);
      return lost.filter((f) => !past.includes(f) && refsOf(t, f) > 0);
    });
  }
  /**
   * The owner gives up on the files that are lost: they are counted no more, their talks say that they were lost, and
   * the log keeps which they were. `count`: as many as the owner has read of.
   */
  async letGo(count: number): Promise<void> {
    const lost = (): string[] => {
      const files = this.#lost();
      if (files.length !== count) throw new XinuError('conflict', 'other files are lost now');
      return files;
    };
    const files = lost();
    const { store, clock } = this.#p;
    const shown = await this.#shown(files);
    // A run may have found a good copy in the meantime.
    lost();
    store().tx((t) => {
      for (const s of shown) {
        markLost(t, s, true);
        const { sha256, name, thread } = s;
        const body = {
          ...{ did: 'let_file_go', file: sha256 },
          ...(name === null ? {} : { name }),
          ...(thread === null ? {} : { thread }),
        };
        this.#p.audit().append(t, { kind: 'backup', body });
      }
      noteLetGo(t, [...new Set([...letGoFiles(t), ...files])], clock.now());
      if (files.length > 0) libraryChanged(t);
    });
    if (this.#here !== null) this.#here = { ...this.#here, lost: [] };
  }
  #shown(files: readonly string[]): Promise<Shown[]> {
    const { store, dir } = this.#p;
    return shownIn(store(), files, () => stat(dir.root));
  }
  /** `lost`: by a run; null: a test does not know. */
  async #nameHere(
    r: Run,
    index: BackupIndex,
    lost: readonly string[] | null,
    database: string,
  ): Promise<void> {
    const about = (files: readonly string[]): Promise<Whereabouts[]> =>
      files.length === 0
        ? Promise.resolve([])
        : r.worker.do('whereabouts', { path: database, files: [...files] });
    const since = this.sets().find((s) => s.damaged === 0)?.at ?? this.#p.clock.now();
    const past = this.#p.store().readTx(letGoFiles);
    const inVain = [...index.here].flatMap(([f, tries]) => (tries < TRIES ? [] : [f]));
    this.#here = {
      ofRun: lost !== null,
      lost: lost === null ? (this.#here?.lost ?? []) : await about(lost.filter((f) => !past.includes(f))),
      toPutBack: (await about(inVain)).map((f) => ({ ...f, since: Math.max(since, f.at) })),
    };
  }
  /** What the last run or test found; null: there was none since the start. */
  filesHere(): FilesHere | null {
    return this.#here;
  }
  /** `inVain`: of those that are good at the destination, the ones that could not be put back. */
  countHere(): { lost: number; toPutBack: number; inVain: number } {
    const here = [...(this.#cached()?.here.values() ?? [])];
    return {
      lost: this.#lost().length,
      ...{ toPutBack: here.length, inVain: here.filter((tries) => tries >= TRIES).length },
    };
  }

  /** The same as each run does by itself. Resolves with how many it put back. */
  putBack(): Promise<number> {
    return this.#alone('run', async (r) => {
      if (!(await r.place.to.stat()).present) throw trouble('destination_missing');
      await r.place.checkFormat({ write: false });
      const index = await this.#indexOf(r);
      const before = index.here.size;
      const bad = await this.#putBackHere(r, index);
      await this.#mark(r, index);
      index.save();
      return before - bad.length - index.here.size;
    });
  }

  // -- A new set

  /**
   * The set of the run before, when that failed only after it was whole: at a disk that refused something while it was
   * cleared. Then this run does the rest, and writes no second one within the day.
   */
  async #leftOver(r: Run, reason: Reason, index: BackupIndex): Promise<Published | null> {
    if (reason === 'owner') return null;
    const name = this.#p.store().readTx(unfinishedSets).at(-1);
    const s = knownSets(index).find((known) => known.name === name);
    if (s === undefined || s.epoch !== r.epoch || s.damaged > 0 || isStale(s, this.#purges())) return null;
    const age = this.#p.clock.now() - s.at;
    if (age < 0 || age >= DUE_MS || (await this.#check(r, s.name)).some((c) => !c.ok)) return null;
    return { manifest: await this.#manifest(r, index, s.name), bytes: 0 };
  }

  /**
   * Before another set is begun, the half ones of this Mac go, and of the whole ones whose runs did not end well all but
   * the newest. A disk that takes files and lets none go is not filled: at the limit nothing more is sent there.
   */
  async #makeWay(r: Run, index: BackupIndex): Promise<void> {
    const { clock, store, held } = this.#p;
    const there = await setsThere(r.place.to);
    const best = this.newestGood()?.name;
    if (store().readTx(unfinishedSets).length >= UNFINISHED_MAX) await this.#marks(r, index);
    const left = store()
      .readTx(unfinishedSets)
      .filter((name) => there.has(name) && readSetName(name)?.epoch === r.epoch)
      .filter((name) => index.sets.get(name)?.kept == null && held?.().includes(name) !== true);
    const whole = left.filter((name) => index.sets.has(name));
    const over = whole.filter((n) => n !== best).slice(0, Math.max(0, whole.length - UNFINISHED_MAX + 1));
    const stays = new Set(left);
    for (const name of [...left.filter((n) => !index.sets.has(n)), ...over]) {
      goOn(r.signal);
      try {
        if (!index.sets.has(name)) await this.#mustBeGone(r, name);
        await removeSet(r.place.to, name);
        if (index.sets.has(name)) index.dropped(name);
        stays.delete(name);
      } catch (e) {
        if (reasonOf(e) !== 'destination_unreadable') throw e;
      }
    }
    index.save();
    store().tx((t) => noteUnfinished(t, [...stays], clock.now()));
    const removed = over.filter((name) => !stays.has(name));
    if (removed.length > 0) this.#audit({ did: 'prune', sets: removed });
    if (stays.size >= UNFINISHED_MAX) throw trouble('destination_unreadable');
  }

  async #publishTwice(r: Run, reason: Reason, index: BackupIndex): Promise<Published> {
    await this.#makeWay(r, index);
    try {
      return await this.#publish(r, reason, index);
    } catch (e) {
      // A sweep may have taken a file that the copy names. Then a new copy does not name it.
      const isSwept = reasonOf(e) === 'blob_missing' && e instanceof SweptBlob;
      const isFull = reasonOf(e) === 'destination_full';
      if (!isSwept && !(isFull && (await this.#makeRoom(r, index)))) throw e;
      goOn(r.signal);
      emptyFolders(this.#backup);
      return this.#publish(r, reason, index);
    }
  }

  /** What may go anyway goes before the new set when there is no room for it. False: nothing could. */
  async #makeRoom(r: Run, index: BackupIndex): Promise<boolean> {
    const best = this.newestGood()?.name;
    if (best === undefined || this.#p.store().readTx(removesNothing) > 0) return false;
    try {
      if ((await this.#check(r, best)).some((c) => !c.ok)) return false;
      return await this.#clearOld(r, index, best, 'before');
    } catch (e) {
      if (reasonOf(e) !== 'destination_unreadable') throw e;
      this.#p.log.info('backup.no_room_made', { reason: 'destination_unreadable' });
      return false;
    }
  }

  async #publish(r: Run, reason: Reason, index: BackupIndex): Promise<Published> {
    const { home, identity } = this.#p;
    const before = this.#purges();
    const facts = await this.#copy(r);
    const homeCommit = facts.homeCommit;
    if (homeCommit === null) throw new XinuError('conflict', 'home/ has no history yet');
    FAULT: await faultAt('before_home_pack');
    const pack = join(this.#backup, 'staging', 'home.pack');
    const history = await historyOf(await home(), homeCommit);
    goOn(r.signal);
    await writeFile(pack, history, { flag: 'wx', mode: 0o600, flush: true });
    FAULT: await faultAt('after_home_pack');

    const dbSize = statSync(this.#db).size;
    const missing = facts.blobs.filter((b) => !index.blobs.has(b.sha256));
    const bytes = [dbSize, statSync(pack).size, ...missing.map((b) => b.size)]
      .map(sealedSize)
      .reduce((a, b) => a + b, 0);
    const { freeBytes } = await r.place.to.stat();
    if (freeBytes !== null && freeBytes < bytes + SPARE) throw trouble('destination_full');

    const { lost, ...blobs } = await this.#sendBlobs(r, missing, index);
    let { sent } = blobs;
    await this.#lookHere(r, index, []);
    const bad = await this.#putBackHere(r, index);
    if (bad.length > 0) {
      lost.push(...facts.blobs.filter((b) => bad.includes(b.sha256)));
      await this.#mark(r, index);
    }
    const at = await this.#timeOf(r, facts);
    const set = setName(at, facts.epoch, facts.headSeq);
    // Before its first file, so that whatever comes of it is found again.
    this.#p.store().tx((t) => noteUnfinished(t, [...unfinishedSets(t), set], this.#p.clock.now()));
    try {
      const files: BackupManifest['files'] = [];
      FAULT: await faultAt('before_db_put');
      for (const [name, from] of [
        ['db.age', this.#db],
        ['home.age', pack],
      ] as const) {
        const to = r.place.outbox(inSet(set, name));
        const made = await r.worker.do('seal', { from, to, key: r.key });
        await r.place.put(inSet(set, name), made, to);
        files.push({ name, sha256: made.sha256, plainSha256: made.plainSha256, size: made.size });
        sent += made.size;
      }
      FAULT: await faultAt('after_db_put');
      const manifest: BackupManifest = {
        ...{ v: 1, set, at, reason, installId: r.installId, epoch: facts.epoch, headSeq: facts.headSeq },
        ...{ schemaVersion: facts.schemaVersion, appVersion: this.#p.version(), homeCommit },
        ...{ auditHead: facts.auditHead, identityPub: identity().publicKey() },
        ...this.#known(facts, before),
        files,
        blobs: facts.blobs.flatMap((b) => {
          const at = index.blobs.get(b.sha256);
          return at === undefined ? [] : [{ plain: b.sha256, stored: at.stored, size: at.size }];
        }),
        ...(lost.length === 0 ? {} : { lost: lost.map((b) => ({ plain: b.sha256, size: b.size })) }),
      };
      goOn(r.signal);
      // A purge that came meanwhile was not in the copy, so the set would hold what it takes away.
      if (this.#purges().length !== before.length) throw trouble('stopped');
      this.#noteWrote(set);
      FAULT: await faultAt('before_manifest_put');
      await r.place.putText(inSet(set, 'manifest.age'), JSON.stringify(manifest));
      FAULT: await faultAt('after_manifest_put');
      FAULT: await faultAt('before_verify');
      const wrong = (await this.#check(r, set, manifest)).filter((c) => !c.ok);
      if (wrong.length > 0) throw trouble('not_as_written');
      goOn(r.signal);
      index.named(set, { ...factsOf(manifest), kept: null, whole: true }, manifest.blobs);
      index.save();
      await this.#nameHere(
        r,
        index,
        lost.map((b) => b.sha256),
        this.#db,
      );
      FAULT: await faultAt('after_verify');
      return { manifest, bytes: sent };
    } catch (e) {
      // Not with the thread, which may have been ended; the destination is asked by itself.
      if (!index.sets.has(set)) await removeSet(r.place.to, set).catch(() => undefined);
      throw e;
    }
  }

  /** Now, or just after the last set of the same state, so that a clock that was set back puts no set before it. */
  async #timeOf({ place }: Run, { epoch, headSeq }: CopyFacts): Promise<number> {
    const same = [...(await setsThere(place.to)).keys()]
      .flatMap((name) => readSetName(name) ?? [])
      .filter((s) => s.epoch === epoch && s.headSeq === headSeq);
    return Math.max(this.#p.clock.now(), ...same.map((s) => s.at + 1000));
  }

  get #db(): string {
    return join(this.#backup, 'staging', 'db.sqlite');
  }

  #copy(r: Run): Promise<CopyFacts> {
    return this.#copyInto(this.#db, r.worker, r.running);
  }
  async #copyInto(path: string, worker: WorkerLink, running: Running): Promise<CopyFacts> {
    const { clock, store } = this.#p;
    const { signal } = running.abort;
    const until = clock.elapsed() + SNAPSHOT_MS;
    FAULT: await faultAt('before_snapshot');
    goOn(signal);
    const copying = store().snapshotInto(path, () => !signal.aborted && clock.elapsed() < until);
    running.copying = copying.catch(() => undefined);
    try {
      await copying;
    } catch (e) {
      if (!signal.aborted && clock.elapsed() >= until) throw trouble('snapshot_slow');
      throw e;
    }
    FAULT: await faultAt('after_snapshot');
    return worker.do('clean', { path });
  }

  /** The purges that are over in the copy: not one that was still under way in it. */
  #known({ openPurges, ledgerN }: CopyFacts, before: readonly PurgeLine[]) {
    const over = before.filter((p) => p.n <= ledgerN && !openPurges.includes(p.id));
    return { ledgerN, purges: over.map((p) => p.id) };
  }
  #purges(): PurgeLine[] {
    const all = this.#p.ledger()?.purges() ?? [];
    if (!all.some((p) => p.keep === true)) return all;
    const done = new Set(this.#p.store().readTx(keepsDone));
    return all.map(({ keep, ...p }) => (keep === true && !done.has(p.id) ? { ...p, keep } : p));
  }

  /** `lost`: those that are damaged here, and lie nowhere else. They end no run. */
  async #sendBlobs(
    r: Run,
    missing: CopyFacts['blobs'],
    index: BackupIndex,
  ): Promise<{ sent: number; lost: CopyFacts['blobs'] }> {
    const lost: CopyFacts['blobs'] = [];
    let sent = 0;
    let unsaved = 0;
    try {
      for (const b of missing) {
        const { sha256 } = b;
        FAULT: await faultAt('before_blob_put');
        goOn(r.signal);
        const to = join(this.#backup, 'outbox', 'blob.part');
        const made = await this.#sealBlob(r, sha256, to);
        if (made === null) {
          lost.push(b);
          rmSync(to, { force: true });
          continue;
        }
        await r.place.put(blobName(made.sha256), made, to);
        FAULT: await faultAt('after_blob_put');
        index.blobs.set(sha256, { stored: made.sha256, size: made.size, read: this.#p.clock.now() });
        index.loose.add(made.sha256);
        sent += made.size;
        if (++unsaved % INDEX_EVERY === 0) index.save();
      }
    } finally {
      if (unsaved > 0) index.save();
    }
    return { sent, lost };
  }

  /** Null: it is damaged, and the database still needs it. */
  async #sealBlob(r: Run, sha256: string, to: string): Promise<SealedFile | null> {
    const from = join(this.#p.dir.blobs, sha256);
    // One whose transaction has just ended may still wait for its name; asking for it gives it one.
    if (!existsSync(from)) await firstOf(this.#p.blobs().open(sha256)).catch(() => undefined);
    try {
      return await r.worker.do('sealBlob', { from, to, sha256, key: r.key });
    } catch (e) {
      if (reasonOf(e) !== 'blob_missing') throw e;
      if (this.#p.store().readTx((t) => refsOf(t, sha256)) === 0) throw new SweptBlob();
      return null;
    }
  }

  /** Before the set is there, so that no crash makes it look like the set of another. */
  #noteWrote(set: string): void {
    const { store, clock } = this.#p;
    store().tx((t) => {
      const last = (JSON.parse(metaOf(t, WROTE) ?? '[]') as string[]).at(-1);
      putMeta(t, WROTE, JSON.stringify(last === undefined ? [set] : [last, set]), clock.now());
    });
  }
  #markGood(m: BackupManifest, bytes: number): void {
    const { store, clock } = this.#p;
    store().tx((t) => {
      putMeta(t, 'backup_last_good_at', m.at, clock.now());
      noteUnfinished(t, [], clock.now());
      this.#p.audit().append(t, {
        kind: 'backup',
        body: { did: 'run', set: m.set, reason: m.reason, bytes, blobs: m.blobs.length },
      });
    });
  }

  // -- Is a set as it was written?

  /** Reads the manifest back and looks at every file that it names. `expected`: what was meant to be written. */
  async #check({ place }: Run, set: string, expected?: BackupManifest): Promise<Check[]> {
    let m: BackupManifest;
    try {
      m = await manifestOf(place, set);
    } catch (e) {
      if (!isUnreadable(e)) throw e;
      return [{ name: 'manifest', ok: false, detail: reasonOf(e) ?? 'missing' }];
    }
    const same = expected === undefined || JSON.stringify(m) === JSON.stringify(expected);
    const files = (await setsThere(place.to)).get(set) ?? new Map<string, number>();
    const blobs = new Map((await place.to.list('blobs/')).map((f) => [f.name, f.size]));
    return [{ name: 'manifest', ok: same }, ...checksOf(m, files, blobs)];
  }

  /** Of a set that is there, the newest good one if none is named. */
  verify(set?: string): Promise<Check[]> {
    return this.#alone('run', async (r) => {
      if (!(await r.place.to.stat()).present) throw trouble('destination_missing');
      await r.place.checkFormat({ write: false });
      const name = set ?? this.newestGood()?.name;
      if (name === undefined || readSetName(name) === null)
        throw new XinuError('not_found', 'there is no such set');
      const checks = await this.#check(r, name);
      if (checks.some((c) => !c.ok)) {
        const broken = checks.some((c) => !c.ok && c.name !== 'blobs');
        const bad = await this.#goneThere(r);
        await this.#noted(r, { set: name, opened: [], bad, unread: [], broken });
      }
      this.#audit({ did: 'verify', set: name, ok: checks.every((c) => c.ok) });
      return checks;
    });
  }

  /** The files that the index knows and that do not lie there with their sizes. */
  async #goneThere({ place }: Run): Promise<string[]> {
    const there = new Map((await place.to.list('blobs/')).map((f) => [f.name, f.size]));
    return [...(this.#cached()?.blobs.values() ?? [])]
      .filter((b) => there.get(blobName(b.stored)) !== b.size)
      .map((b) => b.stored);
  }

  // -- What goes

  async #prune(r: Run, index: BackupIndex, verified: string): Promise<void> {
    FAULT: await faultAt('before_prune');
    const { clock, store } = this.#p;
    const now = clock.now();
    // A ledger that was made again may lack something, or say something twice: the old sets stay until that is sure.
    const waits = store().readTx(removesNothing);
    if (waits > 0) {
      store().tx((t) => noteRemovesNothing(t, waits - 1, now));
      this.#p.log.info('backup.removes_nothing', { runs: waits - 1 });
      FAULT: await faultAt('after_prune');
      return;
    }
    await this.#clearOld(r, index, verified);
    FAULT: await faultAt('after_prune');
  }
  /**
   * The sets whose time is over, and what no set names. Whether anything went. `before` a new set, the ones whose time is
   * over once it is there go already.
   */
  async #clearOld(
    r: Run,
    index: BackupIndex,
    verified: string,
    when: 'before' | 'after' = 'after',
  ): Promise<boolean> {
    const { clock, store, held } = this.#p;
    await this.#marks(r, index);
    const [now, purges] = [clock.now(), this.#purges()];
    const coming: KnownSet = {
      ...{ name: '', at: now, epoch: r.epoch, headSeq: Number.MAX_SAFE_INTEGER },
      ...{ purges: [], kept: null, damaged: 0 },
    };
    const sets = [...knownSets(index), ...(when === 'before' ? [coming] : [])];
    const gone = toRemove({
      ...{ sets, purges, verified, now, held: held?.() ?? [] },
      zone: store().readTx((t) => ownerZone(t)),
    });
    const wentToo = await this.#clear(r, index, gone, when);
    if (gone.length > 0) this.#audit({ did: 'prune', sets: gone });
    return gone.length > 0 || wentToo;
  }

  /**
   * Takes these sets away, then what a crash or a pulled plug left half, and then the blobs that no manifest names any
   * more. Nothing goes before all that stays was found and read: a disk that hides or refuses a file ends it here. When
   * a manifest is damaged, nobody knows what it named, and all blobs stay. Resolves with whether anything else than
   * these sets went. `before` a new set, what was sent for it alone is no reason to look for more.
   */
  async #clear(
    r: Run,
    index: BackupIndex,
    gone: readonly string[],
    when: 'before' | 'after' = 'after',
  ): Promise<boolean> {
    const { to } = r.place;
    const now = this.#p.clock.now();
    const sets = await setsThere(to);
    const half: string[] = [];
    for (const [name, files] of sets) {
      if (files.has('manifest.age')) continue;
      if (index.sets.has(name)) throw trouble('destination_unreadable');
      if ((readSetName(name)?.at ?? now) + PARTIAL_MS >= now) continue;
      await this.#mustBeGone(r, name);
      half.push(name);
    }
    if ([...index.sets.keys()].some((name) => !sets.has(name))) throw trouble('destination_unreadable');
    const there = await to.list('blobs/');
    const known = new Set([...index.blobs.values()].map((b) => blobName(b.stored)));
    const isNamed = when === 'before' || index.loose.size === 0;
    const isTidy = isNamed && index.bad.size + index.gone.size === 0 && there.every((f) => known.has(f.name));
    const stays = [...sets].flatMap(([name, files]) =>
      files.has('manifest.age') && !gone.includes(name) ? [name] : [],
    );
    const needed = gone.length === 0 && isTidy ? null : await this.#neededBy(r, index, stays);
    // Forgotten before any set goes: when this is cut, the next clearing meets files that it does not know, and goes on.
    if (needed !== null) {
      for (const [plain, b] of index.blobs) if (!needed.has(blobName(b.stored))) index.blobs.delete(plain);
      index.save();
    }
    if (gone.length > 0) this.#noteBest(gone);
    for (const set of gone) {
      await removeSet(to, set);
      index.dropped(set);
      index.save();
    }
    for (const set of half) await removeSet(to, set);
    const ofSets = stays.flatMap((s) => [inSet(s, 'manifest.age'), inSet(s, 'kept.age')]);
    index.doubtOnly(new Set([...there.map((f) => f.name), ...ofSets]));
    index.save();
    if (needed === null) return half.length > 0;
    const unnamed = there.filter((f) => !needed.has(f.name));
    for (const { name } of unnamed) await r.place.to.remove(requireStoredName(name));
    for (const names of [index.bad, index.gone])
      for (const stored of names.keys()) if (!needed.has(blobName(stored))) names.delete(stored);
    index.loose.clear();
    index.save();
    return half.length + unnamed.length > 0;
  }
  /** The blobs that these sets name; null: one of them is damaged. */
  async #neededBy(r: Run, index: BackupIndex, sets: readonly string[]): Promise<Set<string> | null> {
    const needed = new Set<string>();
    let isWhole = true;
    for (const name of sets) {
      try {
        for (const b of (await this.#manifest(r, index, name)).blobs) needed.add(blobName(b.stored));
      } catch (e) {
        if (!isUnreadable(e)) throw e;
        this.#p.log.info('backup.manifest_unreadable', { set: name, reason: reasonOf(e) ?? null });
        const known = index.sets.get(name);
        if (known !== undefined) known.whole = false;
        isWhole = false;
      }
    }
    return isWhole ? needed : null;
  }

  /**
   * The owner's word on one set: to keep it in spite of the purges that came after it, or not to. One that still holds
   * what was purged goes at once then, also when it is the last.
   */
  keep(set: string, keep: boolean): Promise<void> {
    return this.#alone('run', async (r) => {
      await this.#enter(r);
      const index = await this.#indexOf(r);
      const known = index.sets.get(set);
      if (known === undefined) throw new XinuError('not_found', 'there is no such set');
      await this.#marks(r, index);
      const purges = this.#purges();
      const [one] = knownSets(index).filter((s) => s.name === set);
      if (keep) {
        await this.#keepIn(
          r,
          index,
          set,
          purges.map((p) => p.id),
        );
      } else if (one !== undefined && isStale(one, purges)) {
        await this.#clear(r, index, [set]);
      } else {
        await r.place.to.remove(inSet(set, 'kept.age'));
        known.kept = null;
        index.save();
      }
      this.#audit({ did: keep ? 'keep' : 'let_go', set });
    });
  }

  /**
   * Before these sets go: the last good backup is the one that will be left, and there may be none. Were it said after
   * them, a removal that is cut would leave the time of a set that is gone.
   */
  #noteBest(gone: readonly string[]): void {
    const { store, clock } = this.#p;
    const left = this.sets().findLast((s) => this.isGood(s.name) && !gone.includes(s.name));
    if (left === undefined || left.name !== this.newestGood()?.name)
      store().tx((t) => putMeta(t, 'backup_last_good_at', left?.at ?? null, clock.now()));
  }

  #audit(body: JsonObject): void {
    this.#p.store().tx((t) => this.#p.audit().append(t, { kind: 'backup', body }));
  }

  // -- What is known without asking the destination

  #cached(): BackupIndex | null {
    const { store, dir } = this.#p;
    const fingerprint = store().readTx((r) => metaOf(r, 'backup_destination'));
    if (this.#index !== null || fingerprint === null) return this.#index;
    const { fingerprint: of } = JSON.parse(fingerprint) as { fingerprint: string };
    return (this.#index = BackupIndex.read(dir.root, of));
  }
  /** Oldest first. */
  sets(): KnownSet[] {
    const index = this.#cached();
    return index === null ? [] : knownSets(index).sort(inOrder);
  }
  /** Whether all of it can be opened. What was lost on the Mac before is not in it, and it is good without. */
  isGood(set: string): boolean {
    const s = this.#cached()?.sets.get(set);
    return s !== undefined && isWhole(s);
  }
  /** Whether it is of ours at all: one that nobody can read is no backup to speak of. */
  isKnown(set: string): boolean {
    return this.#cached()?.sets.get(set)?.installId !== '';
  }
  newestGood(): KnownSet | null {
    return this.sets().findLast((s) => this.isGood(s.name)) ?? null;
  }
  stale(): KnownSet[] {
    const purges = this.#purges();
    return this.sets().filter((s) => isStale(s, purges));
  }
  /** `deleteBy`: when the first of them is due. `waitsForNewSet`: none can go yet, as no newer set knows the purge. */
  olderSets(): { count: number; deleteBy: number | null; waitsForNewSet: boolean } {
    const purges = this.#purges();
    const stale = this.stale();
    const best = this.newestGood();
    const waits = stale.length > 0 && (best === null || isStale(best, purges));
    return { count: stale.length, deleteBy: staleBy(stale, purges), waitsForNewSet: waits };
  }
  /** Another destination or another key: what was known is of the old one. */
  forget(): void {
    this.#index = null;
    this.#here = null;
  }
}

const goOn = (signal: AbortSignal): void => {
  if (signal.aborted) throw trouble('stopped');
};

/** The database names a file that has gone since the copy was made. */
class SweptBlob extends XinuError {
  constructor() {
    const { code, message, details } = trouble('blob_missing');
    super(code, message, details);
  }
}

const refsOf = (r: Reader, sha256: string): number =>
  Number(r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha256])?.['refs'] ?? 0);

const factsOf = (m: BackupManifest): Omit<IndexedSet, 'kept' | 'whole'> => ({
  ...{ purges: m.purges, installId: m.installId, bad: [], lost: m.lost?.map((l) => l.plain) ?? [] },
});
const isWhole = (s: IndexedSet): boolean => s.whole && s.bad.length === 0;

/**
 * Fetches a stored file and opens it. `damaged`: it is gone, or is not what the manifest says. `unread`: the disk, which
 * is there, would not read it just now. Any other trouble throws.
 */
export async function opens(
  place: SealedPlace,
  b: { plain: string; stored: string; size: number },
  to: string,
): Promise<'right' | 'damaged' | 'unread'> {
  try {
    const made = await place.getFile(blobName(b.stored), to);
    const isRight = made.sha256 === b.stored && made.plainSha256 === b.plain && made.size === b.size;
    return isRight ? 'right' : 'damaged';
  } catch (e) {
    if (['set_damaged', 'file_missing'].includes(reasonOf(e) ?? '')) return 'damaged';
    if (reasonOf(e) === 'destination_unreadable') return 'unread';
    throw e;
  }
}

async function historyOf(home: HomeRepo, commit: string): Promise<Uint8Array> {
  try {
    return await home.exportAt(commit);
  } catch (e) {
    if (e instanceof XinuError && e.code !== 'tool_failed') throw e;
    throw trouble('home_damaged');
  }
}
const knownSets = (index: BackupIndex): KnownSet[] =>
  [...index.sets].flatMap(([name, s]) => {
    const read: SetName | null = readSetName(name);
    const damaged = s.bad.length + (s.whole ? 0 : 1);
    return read === null ? [] : [{ ...read, purges: s.purges, kept: s.kept, damaged }];
  });

/** Every set that has any file, with the sizes of its files. */
export async function setsThere(to: Destination): Promise<Map<string, Map<string, number>>> {
  const sets = new Map<string, Map<string, number>>();
  for (const { name, size } of await to.list('sets/')) {
    const [, set = '', file = ''] = name.split('/');
    sets.set(set, (sets.get(set) ?? new Map<string, number>()).set(file, size));
  }
  return sets;
}

/** The manifest first: from then on it is no set, whatever comes in between. */
export async function removeSet(to: Destination, set: string): Promise<void> {
  for (const file of ['manifest.age', ...SET_FILES.filter((f) => f !== 'manifest.age')] as const)
    await to.remove(inSet(set, file));
}

export async function manifestOf(place: SealedPlace, set: string): Promise<BackupManifest> {
  const text = await place.getText(inSet(set, 'manifest.age'));
  if (text === null) throw new XinuError('not_found', 'there is no such set', { reason: 'file_missing' });
  return readManifest(text, set);
}
/** A mark that cannot be read counts as none: what is not surely kept is not kept for ever. */
async function keptOf(place: SealedPlace, set: string): Promise<string[] | null> {
  try {
    const text = await place.getText(inSet(set, 'kept.age'));
    return text === null ? null : readKept(text, set).purges;
  } catch (e) {
    if (isUnreadable(e)) return null;
    throw e;
  }
}
const UNREADABLE = ['set_damaged', 'set_forged', 'schema_newer', 'file_missing'];
export const isUnreadable = (e: unknown): boolean => UNREADABLE.includes(reasonOf(e) ?? '');

/** Whether each file that a manifest names is there with its size. */
function checksOf(
  m: BackupManifest,
  files: ReadonlyMap<string, number>,
  blobs: ReadonlyMap<string, number>,
): Check[] {
  const lost = m.blobs.filter((b) => blobs.get(blobName(b.stored)) !== b.size).length;
  return [
    ...m.files.map((f) => ({ name: f.name, ok: files.get(f.name) === f.size })),
    {
      name: 'blobs',
      ok: lost === 0,
      ...(lost === 0 ? {} : { detail: `${lost} of ${m.blobs.length} are missing` }),
    },
  ];
}

/** One signal for the batch, even if a reference could not be rewritten. No file details or health fault. */
function libraryChanged(t: Tx): void {
  t.append({ type: 'health.changed', payload: { component: 'library_files', state: 'ok' } });
}

async function isOpen(data: AsyncIterable<Uint8Array>): Promise<boolean> {
  try {
    await firstOf(data);
    return true;
  } catch {
    return false;
  }
}
async function firstOf(data: AsyncIterable<Uint8Array>): Promise<void> {
  for await (const part of data) if (part.length > 0) return;
}

export async function freeAt(path: string): Promise<number> {
  const { bavail, bsize } = await statfs(path);
  return bavail * bsize;
}
