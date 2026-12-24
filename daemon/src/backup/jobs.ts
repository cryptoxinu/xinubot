import type { BackupStatus } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { type BackupTrouble, type Destination, reasonOf, trouble } from './destination.ts';
import { type BACKUP_STATES, LATE_MS, Said, TELL_MS, tellOnce } from './health.ts';
import { choosePlace, chosen, drillDueAt, lastDrillAt, lastGoodAt, lastTested, placeOf } from './known.ts';
import type { Reason } from './manifest.ts';
import { type NotYet, mayConnectIn } from './may-connect.ts';
import { RENEW_MS, STALE_MS } from './retention.ts';
import type { BackupRunner, Check, RunResult, Trial } from './service.ts';

export type BackupState = (typeof BACKUP_STATES)[number];
const HOUR = 60 * 60 * 1000;
/** From two days before a purged set must be gone, a new one is tried for. */
const AHEAD_MS = STALE_MS - RENEW_MS;

export type TestMode = 'light' | 'drill';
/** What part `restore` does to try a set, the newest good one when none is named. It resolves with whether all of it held. */
export type LightTest = (set?: string, mode?: TestMode) => Promise<{ set: string; ok: boolean }>;

export interface BackupsParts {
  clock: Clock;
  log: Logger;
  store: () => Store;
  audit: () => AuditSink;
  destination: () => Destination | null;
  runner: BackupRunner;
  test: () => LightTest | null;
  /** The state of the ledger, for the screens. */
  ledger: () => string;
  /** After each run. `why`: it did not work. */
  ran?: (done: RunResult | null, why?: string) => Promise<void>;
}

/** `BackupService`: what the owner, the jobs and the other lanes ask of the backups. */
export class Backups {
  readonly #p: BackupsParts;
  readonly #said: Said;
  /** The last test of this start. */
  #testFailed = false;
  /** How the last try went; null: well, or none since the start. */
  #last: string | null = null;
  #superseded = false;
  /** What was begun and nobody waits for. */
  #work: Promise<unknown> = Promise.resolve();

  constructor(p: BackupsParts) {
    this.#p = p;
    this.#said = new Said(p.store);
  }

  // -- Runs

  async run(reason: Reason): Promise<RunResult> {
    const { runner } = this.#p;
    if (runner.running) throw trouble('busy');
    try {
      const run = runner.run(reason);
      this.#say();
      const done = await run;
      this.#last = null;
      await this.#p.ran?.(done);
      return done;
    } catch (e) {
      const why = reasonOf(e) ?? (e instanceof XinuError ? e.code : 'failed');
      this.#last = why;
      this.#p.log.error('backup.failed', e, { reason, why });
      await this.#p.ran?.(null, why);
      throw e;
    } finally {
      this.#say();
    }
  }
  /** Begins a run and leaves it to itself: what comes of it is in the state and the log. */
  begin(reason: Reason): void {
    this.#later(this.run(reason));
  }
  /** Without a set the newest good one. */
  verify(set?: string): Promise<Check[]> {
    return this.#p.runner.verify(set);
  }
  keep(set: string, keep: boolean): Promise<void> {
    return this.#p.runner.keep(set, keep);
  }
  /** For the test of a set. */
  lend<T>(fn: (t: Trial) => Promise<T>): Promise<T> {
    return this.#p.runner.lend(fn);
  }
  /** The name of the newest set that is whole; null: there is none. */
  newestGood(): string | null {
    return this.#p.runner.newestGood()?.name ?? null;
  }
  /** Of the ledger by itself, after a new line. */
  copyLedger(): Promise<void> {
    return this.#p.runner.copyLedger();
  }
  get running(): boolean {
    return this.#p.runner.running;
  }
  /** Of a purge: when it resolves, no plain copy is left. */
  halt(): Promise<void> {
    return this.#p.runner.stop();
  }
  /** Resolves when what was begun has ended. */
  async idle(): Promise<void> {
    await this.#work;
    await this.#p.runner.idle();
  }
  #later(work: Promise<unknown>): void {
    const quiet = work.catch(() => undefined);
    this.#work = Promise.all([this.#work, quiet]);
  }

  /** The owner has chosen the folder and typed the three groups back: a first set at once, and its test. */
  configure(p: { label: string; fingerprint: string }): void {
    const { store, clock, audit, runner } = this.#p;
    store().tx((t) => {
      choosePlace(t, p, clock.now());
      audit().append(t, { kind: 'backup', body: chosen(p) });
    });
    runner.forget();
    this.#superseded = false;
    this.#last = null;
    this.#later(this.#first());
  }
  async #first(): Promise<void> {
    if (this.running) await this.#p.runner.idle();
    await this.run('owner');
    await this.test();
  }

  /** Of the newest good set when none is named. The drill, which the owner begins at Xinu Host, opens every file. */
  async test(set?: string, mode: TestMode = 'light'): Promise<boolean> {
    const test = this.#p.test();
    if (test === null) return false;
    try {
      const { ok } = await test(set, mode);
      this.#tested(ok, 'it did not open as it was written');
      return ok;
    } catch (e) {
      // Not a word on the set: it was not tried.
      if (reasonOf(e) === 'busy' || reasonOf(e) === 'stopped') throw e;
      this.#p.log.error('restore.test', e);
      this.#tested(false, reasonOf(e) ?? 'failed');
      return false;
    }
  }
  beginTest(set?: string, mode: TestMode = 'light'): void {
    this.#later(this.test(set, mode));
  }
  testState(): 'ok' | 'never' | 'failed' | 'drill_due' {
    if (this.#testFailed) return 'failed';
    if (this.#p.store().readTx((r) => lastTested(r)) === null) return 'never';
    return this.#drillLate() ? 'drill_due' : 'ok';
  }
  #tested(ok: boolean, why: string): void {
    this.#testFailed = !ok;
    this.#said.say('restore_test', ok ? 'ok' : 'failed', ...(ok ? [] : [why]));
    if (ok) return;
    const { store, clock } = this.#p;
    store().tx((t) => tellOnce(t, 'restore_test_failed', clock.now() - 24 * HOUR));
  }

  /** Rule 34. */
  replaced(): void {
    this.#superseded = true;
    const at = this.#p.store().readTx((r) => placeOf(r)?.at ?? 0);
    this.#p.store().tx((t) => tellOnce(t, 'backup_superseded', at));
  }

  // -- Jobs

  nightly(): void {
    if (this.#configured() && !this.running) this.begin('nightly');
  }

  beginHousekeeping(): void {
    this.#later(this.housekeeping().catch((e: unknown) => this.#p.log.error('backup.housekeeping', e)));
  }
  weekly(): void {
    if (this.#configured() && this.#p.runner.newestGood() !== null) this.beginTest();
  }

  /** Each hour: whether the place is there, what is late, what must go, and what the owner has to hear. */
  async housekeeping(): Promise<void> {
    if (!this.#configured() || this.running) return;
    const was = this.#last;
    const at = await this.#look();
    this.#say();
    if (at !== null) {
      const due = this.#due();
      const again = was !== null || this.#isLate();
      if (again || due) this.begin(due && !again ? 'pre_prune' : 'nightly');
    }
    this.#tell(at?.sameVolumeAsData === true);
  }

  /** Null when it is not there. */
  async #look(): Promise<Awaited<ReturnType<Destination['stat']>> | null> {
    try {
      const at = await this.#p.destination()?.stat();
      if (at?.present === true) return at;
    } catch (e) {
      this.#p.log.error('backup.stat', e);
    }
    this.#last = 'destination_missing';
    return null;
  }

  /** Whether a set must go soon that holds what was purged. A new one is made first, and with it the old one goes. */
  #due(): boolean {
    const { deleteBy } = this.#p.runner.olderSets();
    return deleteBy !== null && deleteBy - AHEAD_MS <= this.#p.clock.now();
  }

  #tell(sameDisk: boolean): void {
    const { store, clock, runner } = this.#p;
    const now = clock.now();
    const { deleteBy, waitsForNewSet, count } = runner.olderSets();
    store().tx((t) => {
      const place = placeOf(t);
      if (place === null) return;
      const good = lastGoodAt(t) ?? place.at;
      if (now - good > TELL_MS) tellOnce(t, 'backup_failed', good, SAYS[this.#last as BackupTrouble] ?? '');
      if (sameDisk) tellOnce(t, 'backup_same_disk', place.at);
      if (waitsForNewSet && deleteBy !== null && deleteBy <= now)
        tellOnce(t, 'backup_sets_stale', deleteBy, count === 1 ? 'It is one.' : `They are ${count}.`);
      const drill = drillDueAt(t);
      if (drill !== null && drill <= now) tellOnce(t, 'restore_drill_due', drill);
    });
  }

  // -- How it is

  #configured(): boolean {
    return this.#p.store().readTx((r) => placeOf(r)) !== null;
  }
  /** A last good set in the future counts as late too: the clock was wrong when it was made, or is now. */
  #isLate(): boolean {
    const now = this.#p.clock.now();
    const good = this.#p.store().readTx((r) => lastGoodAt(r));
    return good === null || now - good > LATE_MS || good > now;
  }

  state(): BackupState {
    if (this.#superseded) return 'superseded';
    if (!this.#configured()) return 'not_configured';
    if (this.running) return 'running';
    if (this.#last === 'destination_missing' || this.#last === 'destination_full') return this.#last;
    if (this.#last !== null) return this.#p.runner.olderSets().waitsForNewSet ? 'prune_pending' : 'failed';
    return this.#isLate() ? 'late' : 'ok';
  }
  #say(): void {
    const state = this.state();
    this.#said.say('backup', state, ...(this.#last === null || state === 'running' ? [] : [this.#last]));
    const tested = this.#p.store().readTx((r) => lastTested(r));
    if (tested !== null && this.#drillLate()) this.#said.say('restore_test', 'drill_due');
  }
  #drillLate(): boolean {
    const due = this.#p.store().readTx((r) => drillDueAt(r));
    return due !== null && due <= this.#p.clock.now();
  }

  status(): BackupStatus {
    const { runner, store } = this.#p;
    const stale = new Set(runner.stale().map((s) => s.name));
    const [good, tested, drill, due] = store().readTx((r) => [
      ...[lastGoodAt(r), lastTested(r)?.at ?? null, lastDrillAt(r), drillDueAt(r)],
    ]);
    const time = (key: string, at: number | null | undefined): object =>
      at === null || at === undefined ? {} : { [key]: at };
    const state = this.state();
    return {
      state,
      ...time('lastGoodAt', good),
      ...time('lastTestAt', tested),
      ...time('lastDrillAt', drill),
      ...time('drillDueAt', due),
      sets: runner
        .sets()
        .filter((s) => runner.isGood(s.name))
        .map((s) => ({ name: s.name, at: s.at, kept: s.kept !== null, stale: stale.has(s.name) })),
      destination:
        state === 'not_configured' || state === 'destination_missing' || state === 'destination_full'
          ? state
          : (this.#last ?? 'ok'),
      ledger: this.#p.ledger(),
    };
  }

  /** For the screen of a purge (L12). */
  olderSets(): { count: number; deleteBy: number | null; waitsForNewSet: boolean } {
    return this.#p.runner.olderSets();
  }
  /** Rule 40, for the guard of L20a. */
  mayConnect(): NotYet | null {
    return this.#p.store().readTx((r) => mayConnectIn(r, this.#p.clock.now()));
  }
}

/** What stands behind the notice that no backup worked. */
const SAYS: Partial<Record<BackupTrouble, string>> = {
  destination_missing: 'The backup disk is not connected.',
  destination_full: 'The backup disk is full.',
  other_key: 'The folder holds backups under another recovery key.',
  snapshot_slow: 'The Mac was too busy to copy its data.',
  copy_damaged: 'The data itself does not pass its check.',
  blob_missing: 'A stored file is missing or damaged.',
  not_as_written: 'The backup disk does not keep what is written to it.',
};
