import type {
  OwnerBody,
  OwnerSigned,
  ReleaseEntry,
  UpdatePrevious,
  UpdateSeen,
  UpdateState,
  UpdateStatus,
} from '@xinu/proto';
import { COMMIT } from '../build-info.ts';
import { putNotice } from '../engine/health.ts';
import { faultAt } from '../engine/fault.ts';
import { PAUSED_BY, isPaused, meta } from '../engine/rows.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { RestoreFiles } from '../restore/journal.ts';
import type { Tx } from '../store/index.ts';
import { openOf } from '../store/index.ts';
import { shippedMigrations } from '../store/migrate.ts';
import type { Health } from '../works.ts';
import { type Releases, freeBytes, isRepository } from './fetch.ts';
import { type BackJournal, UpdateFiles, type UpdateJournal } from './journal.ts';
import type { Waits } from './listener.ts';
import { type ProvenanceCheck, claimOf } from './provenance.ts';
import { FORGED, WHY, type Why, because, isWhy, waitsForWord, whyOf } from './release.ts';
import {
  accountNotes,
  dropSnapshot,
  leftBehind,
  makeSnapshot,
  snapshotNote,
  snapshotSize,
} from './snapshot.ts';
import * as rows from './state.ts';
import { isNewer } from './versions.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long the build before and its copy of the data are kept (L33, rule 9). */
const KEPT_MS = 7 * DAY;
/** How long a run that is at work may go on before the pause ends it. */
const LAST_WORD_MS = 2 * MINUTE;
/** The owner has the page open: it is looked again, but not more often than this. */
const LOOK_AGAIN_MS = 10 * MINUTE;
/** A look that failed is tried again sooner. */
const AFTER_FAILURE_MS = MINUTE;
/** What every device is told: the longest that a good update takes, and one that goes back. */
const AWAY_MS = 5 * MINUTE;
const DISPATCH_MS = 30_000;
const POLL_MS = 500;
/** Xinu Host ends this process within a few seconds of its yes. After so long it will not. */
const HANDOVER_MS = 2 * MINUTE;
/** What stays free beside the image and the copy. */
const FLOOR = 2 * 1000 ** 3;

export interface UpdateParts {
  host: () => Host;
  root: string;
  database: string;
  blobs: string;
  /** The version of Xinu Host that started this process. The daemon has no other one: they are one release. */
  version: () => string;
  /** The parts that work while the system is paused: by them a new build is judged. */
  judged: () => readonly string[];
  releases: () => Releases;
  proves: ProvenanceCheck;
  shutdown: () => void;
  free?: () => Promise<number>;
  /** Set when a newer build has changed the database and did not come up. */
  waits: Waits | null;
}
type Release = Extract<OwnerBody, { kind: 'release' }>;
type Rollback = Extract<OwnerBody, { kind: 'rollback' }>;

const running = (): XinuError =>
  new XinuError('conflict', 'an update is under way', { reason: 'update_running' });
const other = (): XinuError =>
  new XinuError('approval_mismatch', 'this is not the build that is offered now. Look again');

/** An update of Xinu Host with this daemon, and the way back. Nothing here begins without the owner's signature. */
export class Updates {
  readonly files: UpdateFiles;
  readonly #p: UpdateParts;
  readonly #stop = new AbortController();
  #seen: UpdateSeen | null = null;
  #lookedAt: number | null = null;
  #work: Promise<void> | null = null;

  constructor(p: UpdateParts) {
    this.#p = p;
    this.files = new UpdateFiles(p.waits?.root ?? p.root);
  }
  get #h(): Host {
    return this.#p.host();
  }

  // -- What the owner sees

  /** Asks Xinu Host again, for `ways` and for where an update stands. */
  async see(): Promise<UpdateSeen | null> {
    try {
      this.#seen = await this.#h.port('helper').call('system.update.state', {});
    } catch (e) {
      this.#h.log.error('update.state', e);
      this.#seen = null;
    }
    return this.#seen;
  }
  #ways(): UpdateStatus['ways'] {
    if (this.#seen?.updater !== true) return 'no_updater';
    return isRepository(this.#seen.repository) ? 'ready' : 'no_source';
  }

  status(r: Reader): UpdateStatus {
    const { version, waits } = this.#p;
    const at = rows.checkedAt(r);
    const state = rows.stateIn(r);
    const offer = waits === null ? rows.offerIn(r) : null;
    const previous = this.#previous(r);
    return {
      current: { version: version(), commit: COMMIT },
      ...(offer === null || !isNewer(offer.version, version())
        ? {}
        : {
            available: {
              ...{ version: offer.version, commit: offer.commit, digest: offer.sha256 },
              notes: offer.notes ?? '',
            },
          }),
      ...(previous === null ? {} : { previous }),
      ...(state === null ? {} : { state }),
      ...(at === null ? {} : { checkedAt: at }),
      ways: this.#ways(),
    };
  }

  /** Where the way back leads, and from when on data is lost with it. Null: there is none. */
  #previous(r: Reader): UpdatePrevious | null {
    const { waits } = this.#p;
    if (waits !== null)
      return { version: this.#p.version(), until: waits.note.at + KEPT_MS, dataFrom: waits.note.at };
    const kept = rows.keptIn(r);
    if (kept === null || kept.until <= this.#h.clock.now()) return null;
    const { version, until, newSchema } = kept;
    if (!newSchema) return { version, until };
    const note = snapshotNote(this.#p.root);
    return note?.version === version ? { version, until, dataFrom: note.at } : null;
  }

  /** The row `update` of the health window. By it Xinu Host judges a build that it has just put in place. */
  health(): { state: string; detail?: string } {
    if (this.#p.waits !== null) return { state: 'waits_for_owner' };
    const j = this.files.journal();
    if (j?.step !== 'installing' || j.to !== this.#p.version()) return { state: 'ok' };
    const parts = this.#h
      .health()
      .filter((p: Health) => this.#p.judged().includes(p.module) && !j.off.includes(p.module));
    const off = parts.find((p) => p.state === 'degraded');
    if (off !== undefined) return { state: 'failed', detail: off.reason ?? off.module };
    return { state: parts.every((p) => p.state === 'ready') ? 'ok' : 'starting' };
  }

  // -- Looking for a release

  /** The owner looks at the page: what is known goes out now, and what is new comes with the next look. */
  lookSoon(): void {
    const { clock, log } = this.#h;
    const last = this.#lookedAt ?? this.#h.store.readTx((r) => rows.checkedAt(r));
    if (this.#p.waits !== null || this.#ways() !== 'ready' || this.#work !== null) return;
    if (last !== null && last <= clock.now() && clock.now() - last < LOOK_AGAIN_MS) return;
    void this.look().catch((e: unknown) => {
      this.#lookedAt = clock.now() - LOOK_AGAIN_MS + AFTER_FAILURE_MS;
      log.error('update.look', e);
    });
  }

  /** One request that names nobody. It fetches a list and no build. */
  async look(): Promise<void> {
    const { clock, store } = this.#h;
    this.#lookedAt = clock.now();
    const seen = await this.see();
    if (seen === null || this.#p.waits !== null || this.#ways() !== 'ready') return;
    if (store.readTx(isPaused)) return;
    const found = await this.#p.releases().newest(seen.repository, this.#stop.signal);
    store.tx((t) => {
      const now = clock.now();
      rows.putChecked(t, now);
      if (rows.isUnderWay(rows.stateIn(t))) return;
      const before = rows.offerIn(t);
      if (!isNewer(found.version, this.#p.version())) return rows.putOffer(t, null, now);
      rows.putOffer(t, found, now);
      if (before?.version === found.version) return;
      const text = `Version ${found.version} of Xinu Bot is available. Open "Update" to see what it brings and to sign for it.`;
      putNotice(t, { code: 'update_available', text });
    });
  }

  // -- An update

  /** In the transaction that spends the signature. The work begins after it. */
  accept(t: Tx, body: Release, authority: OwnerSigned): void {
    const offer = rows.offerIn(t);
    this.#free(t);
    if (this.#p.waits !== null) throw waitsForWord();
    if (this.#ways() === 'no_updater') throw because('updater_missing', 'unsupported');
    if (offer === null || !isNewer(offer.version, this.#p.version())) throw other();
    if (body.version !== offer.version || body.commit !== offer.commit || body.digest !== offer.sha256)
      throw other();
    this.#say(t, { state: 'checking', version: offer.version });
    this.#audit(t, { what: 'signed', version: offer.version, digest: offer.sha256, keyId: authority.keyId });
    openOf(t).afterCommit.push(() => this.#begin(() => this.#update(offer, authority)));
  }
  #free(t: Tx): void {
    const busy = this.#work !== null || rows.isUnderWay(rows.stateIn(t));
    if (busy || this.files.back() !== null) throw running();
    // Its files and ours would be of two times.
    if (new RestoreFiles(this.files.root).journal() !== null)
      throw new XinuError('conflict', 'a restore is under way', { reason: 'restore_running' });
  }
  #begin(work: () => Promise<void>): void {
    this.#work = work()
      .catch((e: unknown) => this.#h.log.error('update.failed', e))
      .finally(() => (this.#work = null));
  }

  async #update(r: ReleaseEntry, authority: OwnerSigned): Promise<void> {
    const { files } = this;
    const { root, database, releases, proves, version } = this.#p;
    const signal = this.#stop.signal;
    const helper = this.#h.port('helper');
    const health = this.#h.port('hostStatus').health();
    const j: UpdateJournal = {
      ...{ v: 1, step: 'preparing', startedAt: this.#h.clock.now() },
      ...{ from: version(), to: r.version, digest: r.sha256, migrations: shippedMigrations().length },
      off: this.#h.health().flatMap((p) => (p.state === 'degraded' ? [p.module] : [])),
      allowed: (health?.namespaces ?? []).flatMap((n) => (n.permission === 'ok' ? [n.name] : [])),
    };
    let otherwise: Why = 'not_reached';
    try {
      files.emptyStaging();
      files.write(j);
      const seen = await this.see();
      if (seen?.updater !== true) throw because('updater_missing');
      const free = await (this.#p.free ?? (() => freeBytes(root)))();
      if (free < r.size * 2 + snapshotSize(database) * 2 + FLOOR) throw because('disk_low');
      FAULT: await faultAt('before_update_fetched');
      await releases().image(seen.repository, r, files.image(r.sha256), signal);
      FAULT: await faultAt('after_update_fetched');
      const { commit, sha256: digest } = r;
      const proof = await releases().proof(seen.repository, r, signal);
      proves(proof, claimOf({ repository: seen.repository, version: r.version, commit, digest }));
      otherwise = 'not_placed';
      FAULT: await faultAt('before_update_verified');
      await helper.call('system.update.verify', { authority, release: r });
      this.#h.store.tx((t) => this.#say(t, { state: 'verified', version: r.version }));
      FAULT: await faultAt('after_update_verified');
      await this.#still();
      otherwise = 'backup_failed';
      FAULT: await faultAt('before_update_backed_up');
      await this.#backUp();
      FAULT: await faultAt('after_update_backed_up');
      otherwise = 'snapshot_failed';
      FAULT: await faultAt('before_update_copied');
      await this.#copy();
      FAULT: await faultAt('after_update_copied');
      otherwise = 'not_placed';
      this.#h.store.tx((t) => this.#say(t, { state: 'installing', version: r.version }));
      files.write({ ...j, step: 'installing' });
      FAULT: await faultAt('before_update_asked');
      await helper.call('system.update.install', { digest: r.sha256 });
      FAULT: await faultAt('after_update_asked');
    } catch (e) {
      if (signal.aborted) return;
      this.#h.log.error('update.stopped', e, { version: r.version });
      // The answer was lost, not the yes: where it stands says Xinu Host.
      if (!(files.journal()?.step === 'installing' && e instanceof XinuError && e.code === 'outcome_unknown'))
        return this.#giveUp(whyOf(e, otherwise), r.version);
    }
    await this.#follow({ ...j, step: 'installing' }, HANDOVER_MS);
  }

  /** Nothing is under way any more: what runs has ended, and what went out has its answer or is known to have none. */
  async #still(): Promise<void> {
    const { clock } = this.#h;
    // The pause cancels a run. One that is almost done may say its last word first.
    await this.#none("SELECT count(*) AS n FROM runs WHERE state = 'running'", LAST_WORD_MS);
    FAULT: await faultAt('before_update_paused');
    await this.#h.port('engine').pause('update', clock.now() + AWAY_MS);
    await this.#none("SELECT count(*) AS n FROM actions WHERE state = 'dispatched'", DISPATCH_MS);
    FAULT: await faultAt('after_update_paused');
  }
  /** Until this counts nothing, or for so long. */
  async #none(sql: string, limit: number): Promise<void> {
    const { clock, store } = this.#h;
    const until = clock.elapsed() + limit;
    const count = (): number => Number(store.readTx((r) => r.prepare(sql).get())?.['n']);
    while (!this.#stop.signal.aborted && clock.elapsed() < until && count() > 0) await this.#wait(POLL_MS);
    this.#stop.signal.throwIfAborted();
  }

  /** An owner without a backup disk still gets the copy on this Mac, and hears each week that there is no backup. */
  async #backUp(): Promise<void> {
    const backups = this.#h.optional('backupService');
    if (backups === null || backups.state() === 'not_configured') {
      this.#h.log.info('update.no_backup');
      return;
    }
    if (backups.running) await backups.idle();
    await backups.run('pre_update');
  }

  async #copy(): Promise<void> {
    await this.#h.need('bots');
    const { root, blobs, version } = this.#p;
    const { store, clock } = this.#h;
    const history = (commit: string): Promise<Uint8Array> => this.#h.port('homeRepo').exportAt(commit);
    await makeSnapshot({ root, blobs, store, history, now: clock.now(), version: version() });
  }

  // -- How it ends

  /** `patience`: how long a yes of Xinu Host may stay without a deed. At a start there is none to wait for. */
  async #follow(j: UpdateJournal, patience: number): Promise<void> {
    const { clock } = this.#h;
    const until = clock.elapsed() + patience;
    const isNew = this.#p.version() === j.to;
    while (!this.#stop.signal.aborted) {
      const seen = await this.see();
      const about = seen?.to === j.to ? seen.state : 'none';
      if (seen !== null) {
        if (about === 'back' && !isNew)
          return this.#wentBack(j, isWhy(seen.reason) ? seen.reason : 'not_good');
        // Also a build that somebody put here by hand while the journal lay: it runs, and it is the one.
        if (isNew && (about === 'good' || about === 'none')) return this.#isGood(j);
        if (!isNew && about !== 'placing' && about !== 'watching' && clock.elapsed() >= until)
          return this.#giveUp(
            isWhy(seen.reason) ? seen.reason : patience === 0 ? 'interrupted' : 'not_placed',
            j.to,
          );
      }
      await this.#wait(POLL_MS);
    }
  }

  async #giveUp(why: Why, version: string): Promise<void> {
    const note = snapshotNote(this.#p.root);
    // The copy of an earlier update, which its own way back needs, has another version.
    if (note === null || note.version === this.#p.version()) dropSnapshot(this.#p.root);
    this.#h.store.tx((t) => {
      this.#say(t, { state: 'refused', version, reason: why });
      this.#audit(t, { what: 'refused', version, reason: why });
      const text = FORGED.has(why)
        ? `A build that called itself version ${version} was refused. ${WHY[why]} Nothing was changed.`
        : `Version ${version} was not installed. ${WHY[why]} Nothing was changed.`;
      putNotice(t, { code: FORGED.has(why) ? 'update_forged' : 'update_refused', text });
      if (FORGED.has(why))
        t.append({ type: 'health.changed', payload: { component: 'update', state: 'refused', detail: why } });
      this.#goOn(t);
    });
    await this.#h.port('pauseSwitch').after();
    this.files.done('journal');
  }

  async #wentBack(j: UpdateJournal, why: Why): Promise<void> {
    dropSnapshot(this.#p.root);
    this.#h.store.tx((t) => {
      const now = this.#h.clock.now();
      this.#say(t, { state: 'went_back', version: j.to, reason: why });
      this.#audit(t, { what: 'went_back', version: j.from, from: j.to, reason: why });
      // The build before this one went when the new one was put in place.
      rows.putKept(t, null, now);
      const text = `Version ${j.to} did not stay, so ${j.from} runs again and nothing was lost. ${WHY[why]}`;
      putNotice(t, { code: 'update_went_back', text });
      this.#goOn(t);
    });
    await this.#h.port('pauseSwitch').after();
    this.files.done('journal');
  }

  async #isGood(j: UpdateJournal): Promise<void> {
    const allowed = this.#h.port('hostStatus').health()?.namespaces ?? [];
    const lost = j.allowed.filter((name) => allowed.some((n) => n.name === name && n.permission !== 'ok'));
    FAULT: await faultAt('before_update_settled');
    this.#h.store.tx((t) => {
      const now = this.#h.clock.now();
      const newSchema = shippedMigrations().length !== j.migrations;
      this.#say(t, { state: 'good', version: j.to });
      this.#audit(t, { what: 'good', version: j.to, from: j.from, newSchema, lost });
      rows.putKept(t, { version: j.from, until: now + KEPT_MS, newSchema }, now);
      rows.putOffer(t, null, now);
      if (lost.length > 0) {
        const text = `macOS no longer allows this after the update: ${lost.join(', ')}. These parts are off until you allow them again at the Mac.`;
        putNotice(t, { code: 'update_grants_lost', text });
      }
      this.#goOn(t);
    });
    FAULT: await faultAt('after_update_settled');
    await this.#h.port('pauseSwitch').after();
    this.#h.log.info('update.good', { version: j.to, ms: this.#h.clock.now() - j.startedAt });
    this.files.done('journal');
  }

  /** Back to how it was before, unless the owner has paused it meanwhile, or something else speaks against it. */
  #goOn(t: Tx): void {
    const by = meta(t, PAUSED_BY);
    if (!isPaused(t) || (by !== 'update' && by !== 'rollback')) return;
    try {
      t.savepoint(() => this.#h.port('pauseSwitch').write(t, false, by));
    } catch (e) {
      this.#h.log.error('update.resume', e);
    }
  }

  // -- The way back

  acceptBack(t: Tx, body: Rollback, authority: OwnerSigned): void {
    this.#free(t);
    const to = this.#previous(t);
    if (to === null)
      throw new XinuError('not_found', 'there is no build to go back to', { reason: 'no_previous' });
    // What the owner loses is part of what was signed.
    if (body.version !== to.version || body.dataFrom !== to.dataFrom) throw other();
    if (this.#p.waits === null) this.#say(t, { state: 'installing', version: to.version });
    this.#audit(t, {
      what: 'back_signed',
      version: to.version,
      keyId: authority.keyId,
      dataFrom: to.dataFrom ?? 0,
    });
    openOf(t).afterCommit.push(() => this.#begin(() => this.#back(to.version, to.dataFrom, authority)));
  }

  async #back(to: string, dataFrom: number | undefined, authority: OwnerSigned): Promise<void> {
    const { waits, version } = this.#p;
    const { store, clock } = this.#h;
    if (waits === null) await this.#h.port('engine').pause('rollback', clock.now() + AWAY_MS);
    const left =
      waits === null
        ? store.readTx((r) => ({ epoch: store.head().epoch, accounts: accountNotes(r) }))
        : (leftBehind(waits.database) ?? { epoch: waits.note.epoch, accounts: null });
    const j: BackJournal = {
      ...{ v: 1, step: 'asked', startedAt: clock.now(), swaps: waits === null },
      ...{ from: waits?.journal.to ?? version(), to, minEpoch: left.epoch + 1 },
      ...(dataFrom === undefined ? {} : { dataFrom, accounts: left.accounts }),
    };
    try {
      FAULT: await faultAt('before_update_back_asked');
      this.files.writeBack(j);
      FAULT: await faultAt('after_update_back_asked');
      await this.#h.port('helper').call('system.update.back', { authority });
      if (!j.swaps) {
        FAULT: await faultAt('before_update_back_agreed');
        this.files.writeBack({ ...j, step: 'agreed' });
        FAULT: await faultAt('after_update_back_agreed');
        // The next start puts the data back, before anything reads it.
        return this.#p.shutdown();
      }
    } catch (e) {
      if (this.#stop.signal.aborted) return;
      this.#h.log.error('update.back', e);
      if (!(e instanceof XinuError && e.code === 'outcome_unknown' && j.swaps))
        return this.#stays(to, whyOf(e, 'not_placed'));
    }
    await this.#wait(HANDOVER_MS);
    if (!this.#stop.signal.aborted) await this.#stays(to, 'not_placed');
  }

  /** The owner's way back was not taken, and what runs goes on. */
  async #stays(version: string, why: Why): Promise<void> {
    this.files.done('back');
    if (this.#p.waits !== null) return this.sayWaits();
    this.#h.store.tx((t) => {
      this.#say(t, { state: 'refused', version, reason: why });
      this.#audit(t, { what: 'back_refused', version, reason: why });
      this.#goOn(t);
    });
    await this.#h.port('pauseSwitch').after();
  }

  // -- At a start

  sayWaits(): void {
    const { waits } = this.#p;
    if (waits === null) return;
    const reason = isWhy(this.#seen?.reason) ? this.#seen.reason : 'not_good';
    this.#h.store.tx((t) => this.#say(t, { state: 'waits_for_owner', version: waits.journal.to, reason }));
  }

  /** What the last process left. It is judged by what lies on the disk and what Xinu Host says, never by a guess. */
  async settle(): Promise<void> {
    await this.see();
    // This is a later try, and what lies there now is of this process.
    if (this.#work !== null) return;
    const back = this.files.back();
    if (this.#p.waits !== null) {
      // The one that was asked for before this start had no yes that is known: the owner signs again.
      if (back !== null) this.files.done('back');
      return this.sayWaits();
    }
    if (back !== null) {
      if (!isTaken(back, this.#p.version())) await this.#stays(back.to, 'interrupted');
      else this.#isBack(back);
    }
    const j = this.files.journal();
    if (j?.step === 'installing') return this.#begin(() => this.#follow(j, 0));
    const state = this.#h.store.readTx((r) => rows.stateIn(r));
    if (j !== null || rows.isUnderWay(state))
      await this.#giveUp('interrupted', j?.to ?? state?.version ?? '');
  }

  #isBack(back: BackJournal): void {
    dropSnapshot(this.#p.root);
    this.#h.store.tx((t) => {
      const now = this.#h.clock.now();
      this.#say(t, { state: 'went_back', version: back.from });
      this.#audit(t, { what: 'back', version: back.to, from: back.from, dataFrom: back.dataFrom ?? 0 });
      rows.putKept(t, null, now);
      // It always starts paused, and only the owner ends that.
      this.#h.port('pauseSwitch').write(t, true, 'rollback');
    });
    this.files.done('journal');
    this.files.done('back');
  }

  /** Each hour: the time of the build before is over. */
  tidy(): void {
    const { store, clock } = this.#h;
    const kept = store.readTx((r) => rows.keptIn(r));
    if (kept === null || kept.until > clock.now() || this.#work !== null) return;
    if (snapshotNote(this.#p.root)?.version === kept.version) dropSnapshot(this.#p.root);
    store.tx((t) => rows.putKept(t, null, clock.now()));
  }

  /** What was purged is gone from here too. A way back that needs the copy is then no longer offered (L33, rule 9). */
  purged(): void {
    dropSnapshot(this.#p.waits?.root ?? this.#p.root);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#work;
  }

  // -- Parts

  #say(t: Tx, s: Omit<UpdateState, 'at'>): void {
    rows.putState(t, { ...s, at: this.#h.clock.now() });
  }
  #audit(t: Tx, body: Parameters<ReturnType<typeof auditOf>['append']>[1]['body']): void {
    auditOf(this.#h).append(t, { kind: 'update', body });
  }
  #wait(ms: number): Promise<void> {
    const { signal } = this.#stop;
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const timer = this.#h.clock.setTimer(ms, () => {
        signal.removeEventListener('abort', stop);
        resolve();
      });
      const stop = (): void => {
        timer.cancel();
        resolve();
      };
      signal.addEventListener('abort', stop, { once: true });
    });
  }
}
const auditOf = (h: Host) => h.port('audit');

/** Whether Xinu Host has agreed: it said so, or the build that was asked for runs. */
export const isTaken = (b: BackJournal, version: string): boolean =>
  b.step !== 'asked' || (b.swaps && b.to === version);
