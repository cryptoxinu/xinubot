import { existsSync, statSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import type { HomeRepo } from '../bots/home-repo.ts';
import { VERSION } from '../build-info.ts';
import { DISK_FLOOR } from '../engine/disk.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError, diskError } from '../errors.ts';
import type { IdentityKey } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { BlobStore } from '../store/blobs.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Store } from '../store/index.ts';
import { claimPlace, installIdIn, metaOf, putMeta } from './claim.ts';
import { type Destination, reasonOf, trouble } from './destination.ts';
import { BackupIndex, type IndexedSet } from './index.ts';
import { type BackupManifest, type Kept, type Reason, readKept, readManifest } from './manifest.ts';
import { SealedPlace, emptyFolders } from './place.ts';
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
import { WorkerLink } from './worker-link.ts';

const STEPS = ['snapshot', 'home_pack', 'blob_put', 'db_put', 'manifest_put', 'verify', 'prune'] as const;
FAULT: defineFaultPoints(
  'backup',
  STEPS.flatMap((s) => [`before_${s}`, `after_${s}`]),
);

/** What a full destination must have left beside the new files. */
const SPARE = 64 * 1024 * 1024;
const SNAPSHOT_MS = 15 * 60 * 1000;
const PARTIAL_MS = 24 * 60 * 60 * 1000;
/** So many new blobs go before the index is written again. */
const INDEX_EVERY = 100;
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
}

/** What a run needs of the ledger. Without one, nothing was ever purged. */
export interface LedgerSide {
  /** All purges, in order. */
  purges(): PurgeLine[];
  /** The number of the newest line. */
  head(): number;
  /** Joins the ledger here with the one at the destination, which then holds both. */
  exchange(place: SealedPlace): Promise<void>;
}

export interface ServiceParts {
  clock: Clock;
  log: Logger;
  dir: DataDir;
  store: () => Store;
  blobs: () => BlobStore;
  /** `home/` belongs to the bots, and has its history once they have started. Throws while they are off. */
  home: () => HomeRepo | Promise<HomeRepo>;
  identity: () => IdentityKey;
  audit: () => AuditSink;
  ledger: () => LedgerSide | null;
  destination: () => Destination | null;
  key: () => Promise<KeyBundle>;
  /** Free on the volume of the data. */
  free?: () => Promise<number>;
  /** The sets that a restore began from a short while ago (rule 16). */
  held?: () => readonly string[];
  /** Another Mac has taken over: nothing more is written there. */
  superseded: () => Promise<void>;
}

interface Run {
  place: SealedPlace;
  worker: WorkerLink;
  key: KeyBundle;
  signal: AbortSignal;
  installId: string;
  epoch: number;
}
/** What a test of a set works with. */
export interface Trial {
  place: SealedPlace;
  worker: WorkerLink;
  signal: AbortSignal;
  /** Empty, and emptied again after it. */
  folder: string;
  /** What else works in the folder, and must have ended before it is emptied. */
  endsWith(end: () => Promise<unknown>): void;
}
interface Running {
  abort: AbortController;
  ends: (() => Promise<unknown>)[];
  /** Resolves when no plain copy is left. */
  wiped: PromiseWithResolvers<void>;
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
  /** The copy of the database that is being made. */
  #copying: Promise<unknown> = Promise.resolve();
  #index: BackupIndex | null = null;

  constructor(p: ServiceParts) {
    this.#p = p;
  }

  get running(): boolean {
    return this.#running !== null;
  }
  get #backup(): string {
    return join(this.#p.dir.root, 'backup');
  }

  /** At a start: what a crash left goes, before anything else works there. */
  clear(): void {
    emptyFolders(this.#backup);
  }

  /**
   * Does `fn` with the key and a thread, after what is under way with the destination, and leaves `backup/` empty
   * whatever happens. Only one run or test is taken at a time; a copy of the ledger waits its turn.
   */
  async #alone<T>(kind: 'run' | 'copy', fn: (r: Run & Pick<Running, 'ends'>) => Promise<T>): Promise<T> {
    if (kind === 'run' && this.#running !== null) throw trouble('busy');
    const running: Running = {
      ...{ abort: new AbortController(), ends: [], wiped: Promise.withResolvers<void>() },
    };
    const { abort, wiped, ends } = running;
    const worker = new WorkerLink();
    // The plain copies go first and at once. What is on its way to the destination is sealed, and is taken back after it.
    abort.signal.addEventListener('abort', () => {
      void Promise.allSettled([worker.end(), this.#copying, ...ends.map((end) => end())]).then(() => {
        emptyFolders(this.#backup);
        wiped.resolve();
      });
    });
    const work = this.#turn.then(async () => {
      try {
        return await this.#with(worker, abort.signal, (r) => fn({ ...r, ends }));
      } catch (e) {
        throw abort.signal.aborted ? trouble('stopped') : diskError(e);
      } finally {
        await worker.end();
        // A destination that hung may end this long after the stop, when nobody works in the data folder any more.
        if (existsSync(this.#backup)) emptyFolders(this.#backup);
      }
    });
    if (kind === 'run') this.#running = running;
    this.#turn = work
      .catch(() => undefined)
      .finally(() => {
        wiped.resolve();
        if (this.#running === running) this.#running = null;
      });
    return work;
  }

  async #with<T>(worker: WorkerLink, signal: AbortSignal, fn: (r: Run) => Promise<T>): Promise<T> {
    const to = this.#p.destination();
    if (to === null) throw trouble('not_configured');
    goOn(signal);
    const key = await this.#p.key();
    goOn(signal);
    emptyFolders(this.#backup);
    const { clock, store } = this.#p;
    const installId = store().tx((t) => installIdIn(t, clock.now()));
    const place = new SealedPlace({ to, worker, key, backup: this.#backup });
    return fn({ place, worker, key, signal, installId, epoch: store().head().epoch });
  }

  /**
   * Ends a run or a test. When it resolves, no plain copy is left and none is made any more; the files of a half set go
   * from the destination after what is on its way there has ended.
   */
  async stop(): Promise<void> {
    this.#running?.abort.abort();
    await this.#running?.wiped.promise;
  }
  /** When nothing works with the destination any more. */
  async idle(): Promise<void> {
    await this.#turn;
  }

  /** Of the ledger by itself. */
  copyLedger(): Promise<void> {
    return this.#alone('copy', async (r) => {
      await this.#enter(r);
      await this.#p.ledger()?.exchange(r.place);
    });
  }

  /** Lends the place, a thread and an empty folder for the test of a set. It ends as a run does when something is purged. */
  lend<T>(fn: (t: Trial) => Promise<T>): Promise<T> {
    return this.#alone('run', ({ place, worker, signal, ends }) =>
      fn({
        ...{ place, worker, signal, folder: join(this.#backup, 'staging') },
        endsWith: (end) => void ends.push(end),
      }),
    );
  }

  run(reason: Reason): Promise<RunResult> {
    return this.#alone('run', async (r) => {
      const { clock, log } = this.#p;
      const began = clock.elapsed();
      await this.#roomHere();
      await this.#p.home();
      await this.#enter(r);
      await this.#p.ledger()?.exchange(r.place);
      const index = await this.#indexOf(r);
      const { manifest, bytes } = await this.#publishTwice(r, reason, index);
      await this.#prune(r, index, manifest.set);
      const ms = Math.round(clock.elapsed() - began);
      log.info('backup.done', { set: manifest.set, reason, bytes, ms, blobs: manifest.blobs.length });
      return { set: manifest.set, bytes, ms };
    });
  }

  /** The place is there, is under our key and ours to write to. */
  async #enter({ place, installId, epoch }: Run): Promise<void> {
    if (!(await place.to.stat()).present) throw trouble('destination_missing');
    await place.checkFormat({ write: true });
    if ((await claimPlace(place, { installId, epoch }, this.#p.clock.now())) === 'ours') return;
    await this.#p.superseded();
    throw trouble('superseded');
  }

  async #roomHere(): Promise<void> {
    const free = await (this.#p.free ?? (() => freeAt(this.#p.dir.root)))();
    const { size } = statSync(this.#p.dir.database);
    if (free - 2 * size < DISK_FLOOR)
      throw new XinuError('disk_low', 'there is no room for a copy of the database');
  }

  // -- What lies there

  /** The index agrees with the destination afterwards: what is gone there is gone here, and what is new is read. */
  async #indexOf(r: Run): Promise<BackupIndex> {
    const { root } = this.#p.dir;
    const index = BackupIndex.read(root, r.key.fingerprint) ?? BackupIndex.empty(root, r.key.fingerprint);
    const there = new Map((await r.place.to.list('blobs/')).map((f) => [f.name, f.size]));
    const sets = await setsThere(r.place.to);
    for (const name of index.sets.keys())
      if (sets.get(name)?.has('manifest.age') !== true) index.sets.delete(name);
    for (const [name, files] of sets) {
      if (index.sets.has(name) || !files.has('manifest.age')) continue;
      const found = await this.#readSet(r, name, files, there);
      index.sets.set(name, found.set);
      for (const b of found.blobs) index.blobs.set(b.plain, { stored: b.stored, size: b.size });
    }
    for (const [plain, b] of index.blobs)
      if (there.get(blobName(b.stored)) !== b.size) index.blobs.delete(plain);
    index.save();
    this.#index = index;
    return index;
  }

  /** A set that no index knew: after a crash, or on another Mac. One that cannot be read is not good and holds a place. */
  async #readSet(
    r: Run,
    name: string,
    files: ReadonlyMap<string, number>,
    blobs: ReadonlyMap<string, number>,
  ): Promise<{ set: IndexedSet; blobs: BackupManifest['blobs'] }> {
    try {
      const m = await manifestOf(r.place, name);
      const kept = files.has('kept.age') ? await keptOf(r.place, name) : null;
      const good = checksOf(m, files, blobs).every((c) => c.ok);
      return { set: { ledgerN: m.ledgerN, installId: m.installId, kept, good }, blobs: m.blobs };
    } catch (e) {
      if (!isUnreadable(e)) throw e;
      return { set: { ledgerN: 0, installId: '', kept: null, good: false }, blobs: [] };
    }
  }

  // -- A new set

  async #publishTwice(r: Run, reason: Reason, index: BackupIndex): Promise<Published> {
    try {
      return await this.#publish(r, reason, index);
    } catch (e) {
      // A sweep may have taken a file that the copy names. Then a new copy does not name it.
      if (reasonOf(e) !== 'blob_missing' || !(e instanceof SweptBlob)) throw e;
      emptyFolders(this.#backup);
      return this.#publish(r, reason, index);
    }
  }

  async #publish(r: Run, reason: Reason, index: BackupIndex): Promise<Published> {
    const { home, identity } = this.#p;
    const purgesBefore = this.#purges();
    const facts = await this.#copy(r);
    const homeCommit = facts.homeCommit;
    if (homeCommit === null) throw new XinuError('conflict', 'home/ has no history yet');
    FAULT: await faultAt('before_home_pack');
    const pack = join(this.#backup, 'staging', 'home.pack');
    const history = await (await home()).exportAt(homeCommit);
    goOn(r.signal);
    writeFileSync(pack, history, { flag: 'wx', mode: 0o600, flush: true });
    FAULT: await faultAt('after_home_pack');

    const dbSize = statSync(this.#db).size;
    const missing = facts.blobs.filter((b) => !index.blobs.has(b.sha256));
    const bytes = [dbSize, statSync(pack).size, ...missing.map((b) => b.size)]
      .map(sealedSize)
      .reduce((a, b) => a + b, 0);
    const { freeBytes } = await r.place.to.stat();
    if (freeBytes !== null && freeBytes < bytes + SPARE) throw trouble('destination_full');

    let sent = await this.#sendBlobs(r, missing, index);
    const at = await this.#timeOf(r, facts);
    const set = setName(at, facts.epoch, facts.headSeq);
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
        ...{ schemaVersion: facts.schemaVersion, appVersion: VERSION, homeCommit },
        ...{ auditHead: facts.auditHead, identityPub: identity().publicKey() },
        ledgerN: this.#known(facts),
        files,
        blobs: facts.blobs.map((b) => ({ plain: b.sha256, ...placeOf(index, b.sha256) })),
      };
      goOn(r.signal);
      // A purge that came meanwhile was not in the copy, so the set would hold what it takes away.
      if (this.#purges().length !== purgesBefore.length) throw trouble('stopped');
      FAULT: await faultAt('before_manifest_put');
      await r.place.putText(inSet(set, 'manifest.age'), JSON.stringify(manifest));
      FAULT: await faultAt('after_manifest_put');
      FAULT: await faultAt('before_verify');
      const wrong = (await this.#check(r, set, manifest)).filter((c) => !c.ok);
      if (wrong.length > 0) throw trouble('not_as_written');
      index.sets.set(set, { ledgerN: manifest.ledgerN, installId: r.installId, kept: null, good: true });
      index.save();
      this.#markGood(manifest, sent);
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

  async #copy(r: Run): Promise<CopyFacts> {
    const { clock, store } = this.#p;
    const until = clock.elapsed() + SNAPSHOT_MS;
    FAULT: await faultAt('before_snapshot');
    goOn(r.signal);
    const copying = store().snapshotInto(this.#db, () => !r.signal.aborted && clock.elapsed() < until);
    this.#copying = copying.catch(() => undefined);
    try {
      await copying;
    } catch (e) {
      if (!r.signal.aborted && clock.elapsed() >= until) throw trouble('snapshot_slow');
      throw e;
    }
    FAULT: await faultAt('after_snapshot');
    return r.worker.do('clean', { path: this.#db });
  }

  /** How far the set knows the ledger: not beyond a purge that was still under way in the copy. */
  #known(facts: CopyFacts): number {
    const open = new Set(facts.openPurges);
    const first = this.#purges().find((p) => open.has(p.id));
    return first === undefined ? facts.ledgerN : Math.min(facts.ledgerN, first.n - 1);
  }
  #purges(): PurgeLine[] {
    return this.#p.ledger()?.purges() ?? [];
  }

  async #sendBlobs(r: Run, missing: CopyFacts['blobs'], index: BackupIndex): Promise<number> {
    let sent = 0;
    let unsaved = 0;
    try {
      for (const { sha256 } of missing) {
        FAULT: await faultAt('before_blob_put');
        goOn(r.signal);
        const to = join(this.#backup, 'outbox', 'blob.part');
        const made = await this.#sealBlob(r, sha256, to);
        await r.place.put(blobName(made.sha256), made, to);
        FAULT: await faultAt('after_blob_put');
        index.blobs.set(sha256, { stored: made.sha256, size: made.size });
        sent += made.size;
        if (++unsaved % INDEX_EVERY === 0) index.save();
      }
    } finally {
      if (unsaved > 0) index.save();
    }
    return sent;
  }

  async #sealBlob(r: Run, sha256: string, to: string): Promise<SealedFile> {
    const from = join(this.#p.dir.blobs, sha256);
    // One whose transaction has just ended may still wait for its name; asking for it gives it one.
    if (!existsSync(from)) await firstOf(this.#p.blobs().open(sha256)).catch(() => undefined);
    try {
      return await r.worker.do('sealBlob', { from, to, sha256, key: r.key });
    } catch (e) {
      if (reasonOf(e) !== 'blob_missing') throw e;
      const live = this.#p
        .store()
        .readTx((t) => t.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha256]));
      throw Number(live?.['refs'] ?? 0) === 0 ? new SweptBlob() : e;
    }
  }

  #markGood(m: BackupManifest, bytes: number): void {
    const { store, clock } = this.#p;
    store().tx((t) => {
      putMeta(t, 'backup_last_good_at', m.at, clock.now());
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
      const known = this.#cached()?.sets.get(name);
      if (known !== undefined && known.good && checks.some((c) => !c.ok)) {
        known.good = false;
        this.#cached()?.save();
      }
      this.#audit({ did: 'verify', set: name, ok: checks.every((c) => c.ok) });
      return checks;
    });
  }

  // -- What goes

  async #prune(r: Run, index: BackupIndex, verified: string): Promise<void> {
    FAULT: await faultAt('before_prune');
    const { clock, store } = this.#p;
    const now = clock.now();
    const gone = toRemove({
      ...{ sets: knownSets(index), purges: this.#purges(), verified, now, held: this.#p.held?.() ?? [] },
      zone: store().readTx((t) => ownerZone(t)),
    });
    for (const set of gone) await this.#drop(r.place.to, index, set);
    // What a crash or a pulled plug left half: without a manifest it is no set.
    for (const [name, files] of await setsThere(r.place.to)) {
      const at = readSetName(name)?.at ?? now;
      if (!files.has('manifest.age') && at + PARTIAL_MS < now) await removeSet(r.place.to, name);
    }
    await this.#dropBlobs(r, index, gone.length > 0);
    if (gone.length > 0) this.#audit({ did: 'prune', sets: gone });
    FAULT: await faultAt('after_prune');
  }

  async #drop(to: Destination, index: BackupIndex, set: string): Promise<void> {
    await removeSet(to, set);
    index.sets.delete(set);
    index.save();
  }

  /** The blobs that no manifest names any more. When one manifest cannot be read, all of them stay. */
  async #dropBlobs(r: Run, index: BackupIndex, anyGone: boolean): Promise<void> {
    const there = await r.place.to.list('blobs/');
    const known = new Set([...index.blobs.values()].map((b) => blobName(b.stored)));
    if (!anyGone && there.every((f) => known.has(f.name))) return;
    const needed = new Set<string>();
    for (const [name, files] of await setsThere(r.place.to)) {
      if (!files.has('manifest.age')) continue;
      try {
        for (const b of (await manifestOf(r.place, name)).blobs) needed.add(blobName(b.stored));
      } catch (e) {
        if (!isUnreadable(e)) throw e;
        this.#p.log.info('backup.manifest_unreadable', { set: name, reason: reasonOf(e) ?? null });
        return;
      }
    }
    for (const { name } of there) if (!needed.has(name)) await r.place.to.remove(requireStoredName(name));
    for (const [plain, b] of index.blobs) if (!needed.has(blobName(b.stored))) index.blobs.delete(plain);
    index.save();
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
      const purges = this.#purges();
      const [one] = knownSets(index).filter((s) => s.name === set);
      if (keep) {
        const kept: Kept = { v: 1, set, purges: purges.map((p) => p.id) };
        await r.place.putText(inSet(set, 'kept.age'), JSON.stringify(kept));
        known.kept = kept.purges;
        index.save();
      } else if (one !== undefined && isStale(one, purges)) {
        await this.#drop(r.place.to, index, set);
        await this.#dropBlobs(r, index, true);
      } else {
        await r.place.to.remove(inSet(set, 'kept.age'));
        known.kept = null;
        index.save();
      }
      this.#audit({ did: keep ? 'keep' : 'let_go', set });
    });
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
  isGood(set: string): boolean {
    return this.#cached()?.sets.get(set)?.good === true;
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

const placeOf = (index: BackupIndex, plain: string): { stored: string; size: number } => {
  const at = index.blobs.get(plain);
  if (at === undefined) throw trouble('blob_missing');
  return at;
};

const knownSets = (index: BackupIndex): KnownSet[] =>
  [...index.sets].flatMap(([name, s]) => {
    const read: SetName | null = readSetName(name);
    return read === null ? [] : [{ ...read, ledgerN: s.ledgerN, kept: s.kept }];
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

async function firstOf(data: AsyncIterable<Uint8Array>): Promise<void> {
  for await (const part of data) if (part.length > 0) return;
}

async function freeAt(path: string): Promise<number> {
  const { bavail, bsize } = await statfs(path);
  return bavail * bsize;
}
