import type { BackupStatus } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { ownerZone } from '../engine/zone.ts';
import { type BackupTrouble, type Destination, reasonOf, trouble } from './destination.ts';
import {
  type BACKUP_STATES,
  type NoticeCode,
  DUE_MS,
  LATE_MS,
  Said,
  tellFiles,
  tellOnce,
  tellPlace,
  toldBy,
} from './health.ts';
import {
  type Told,
  choosePlace,
  chosen,
  drillDueAt,
  failedTries,
  lastDrillAt,
  lastFailure,
  lastGoodAt,
  lastTested,
  noteFailure,
  noteTestFailure,
  noteTold,
  noteTries,
  placeOf,
  testFailure,
  toldFiles,
} from './known.ts';
import type { Reason } from './manifest.ts';
import { type NotYet, mayConnectIn } from './may-connect.ts';
import { RENEW_MS, STALE_MS } from './retention.ts';
import type { BackupRunner, Bringing, Check, FilesHere, RunResult, Trial } from './service.ts';
import { dayInWords } from './whereabouts.ts';

export type BackupState = (typeof BACKUP_STATES)[number];
const HOUR = 60 * 60 * 1000;
const LAST_CALL_MS = 1500;
/** After a failure the next try comes in an hour, then in two, in four, and from then on after so many. */
const TRY_HOURS_MAX = 8;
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
  /** Waits for the one lock of a host that holds several installations (R-246). Null: not now. */
  heavy?: () => Promise<(() => void) | null>;
  /** A copy of the owner's is on its way back here (R-725). */
  isBringing?: () => boolean;
  /** Whether a test may begin by itself now. */
  mayTest?: () => boolean;
  /** After each run. `why`: it did not work. */
  ran?: (done: RunResult | null, why?: string) => Promise<void>;
}

/** `BackupService`: what the owner, the jobs and the other lanes ask of the backups. */
export class Backups {
  readonly #p: BackupsParts;
  readonly #said: Said;
  #superseded = false;
  /** What was begun and nobody waits for. */
  #work: Promise<unknown> = Promise.resolve();

  constructor(p: BackupsParts) {
    this.#p = p;
    this.#said = new Said(p.store);
  }

  // -- Runs

  async run(reason: Reason): Promise<RunResult> {
    if (this.#p.runner.running) throw trouble('busy');
    if (this.isBringing) throw trouble('restore_open');
    const letGo = this.#p.heavy === undefined ? undefined : await this.#p.heavy();
    if (letGo === null) throw trouble('host_short');
    try {
      return await this.#run(reason);
    } finally {
      letGo?.();
    }
  }
  async #run(reason: Reason): Promise<RunResult> {
    const { runner } = this.#p;
    if (runner.running) throw trouble('busy');
    try {
      const run = runner.run(reason);
      this.#say();
      const done = await run;
      this.#note(null);
      this.#tried(null);
      this.tellFiles();
      await this.#p.ran?.(done);
      // What had not opened was sent again or may open now, which is worth a look.
      const why = this.#p.store().readTx((r) => testFailure(r));
      if (done.mended || (why !== null && NOT_READ.includes(why))) this.#testAfter();
      return done;
    } catch (e) {
      const why = whyOf(e);
      this.#note(why);
      this.#tried(why);
      this.#p.log.error('backup.failed', e, { reason, why });
      await this.#p.ran?.(null, why);
      throw e;
    } finally {
      this.#say();
    }
  }
  /** By itself. While it may not begin, the test of the week looks at the same set. */
  #testAfter(): void {
    if (this.#p.mayTest?.() !== false) this.beginTest();
  }
  #last(): Why | null {
    return this.#p.store().readTx((r) => lastFailure(r)) as Why | null;
  }
  #note(why: Why | null): void {
    const { store, clock } = this.#p;
    const now = clock.now();
    store().tx((t) => {
      if (lastFailure(t) !== why) noteFailure(t, why, now);
      const since = Math.min(goodBefore(t, now) ?? 0, now);
      const code = why === null ? undefined : AT_ONCE[why];
      if (code !== undefined) tellOnce(t, code, since, now);
    });
  }

  /** A run copies the whole database and sends it, so one that goes on failing is tried less and less often. */
  #tried(why: Why | null): void {
    const { store, clock } = this.#p;
    const now = clock.now();
    store().tx((t) => {
      const before = failedTries(t);
      const next =
        why === null || COSTS_NOTHING.includes(why) ? null : { count: (before?.count ?? 0) + 1, at: now };
      if (before !== null || next !== null) noteTries(t, next, now);
    });
  }
  #mayTry(): boolean {
    const tries = this.#p.store().readTx((r) => failedTries(r));
    if (tries === null) return true;
    const waited = this.#p.clock.now() - tries.at;
    const hours = Math.min(2 ** (tries.count - 1), TRY_HOURS_MAX);
    // The look comes each hour, and a run takes a while: half an hour more or less is the same look.
    return waited < 0 || waited >= (hours - 0.5) * HOUR;
  }

  /** Begins a run and leaves it to itself: what comes of it is in the state and the log. */
  begin(reason: Reason): void {
    this.#later(this.run(reason));
  }
  /** Without a set the newest good one. */
  verify(set?: string): Promise<Check[]> {
    return this.#p.runner.verify(set);
  }
  /** When the last good set goes by it, a new one is made at once. */
  async keep(set: string, keep: boolean): Promise<void> {
    const { runner, store } = this.#p;
    await runner.keep(set, keep);
    if (keep || store().readTx((r) => lastGoodAt(r)) !== null) return;
    await runner.idle();
    await this.housekeeping().catch((e: unknown) => this.#p.log.error('backup.housekeeping', e));
  }
  /** For the test of a set. */
  lend<T>(fn: (t: Trial) => Promise<T>): Promise<T> {
    return this.#p.runner.lend(fn);
  }
  /** What a person takes along of the newest whole set (L70, rule 25), and one file of it. */
  carries(): ReturnType<BackupRunner['carries']> {
    return this.#p.runner.carries();
  }
  carry(name: string, to: string): ReturnType<BackupRunner['carry']> {
    return this.#p.runner.carry(name, to);
  }
  /** A copy that comes back to the place of the backups (R-725). */
  bring<T>(fn: (b: Bringing) => Promise<T>): Promise<T> {
    return this.#p.runner.bring(fn);
  }
  /** The name of the newest set that is whole, or else of the newest; null: there is none. */
  newestToTest(): string | null {
    const { runner } = this.#p;
    return (runner.newestGood() ?? runner.sets().findLast((s) => runner.isKnown(s.name)))?.name ?? null;
  }
  /** Of the ledger by itself, after a new line. */
  copyLedger(): Promise<void> {
    return this.#p.runner.copyLedger();
  }
  get isBringing(): boolean {
    return this.#p.isBringing?.() === true;
  }
  get running(): boolean {
    return this.#p.runner.running;
  }
  /** Of a purge: when it resolves, no plain copy is left. */
  halt(): Promise<void> {
    return this.#p.runner.stop();
  }
  /**
   * Of a stop: nothing is left in `backup/`, and nothing gets there any more. What is on its way to the destination then has
   * a moment to arrive; a disk that hangs holds nobody up.
   */
  async close(): Promise<void> {
    await this.#p.runner.close();
    const late = Promise.withResolvers<void>();
    const timer = this.#p.clock.setTimer(LAST_CALL_MS, late.resolve);
    await Promise.race([this.idle(), late.promise]);
    timer.cancel();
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
    // One under the old key, or to the old place, must not count for the new one.
    void runner.stop();
    store().tx((t) => {
      const now = clock.now();
      const before = placeOf(t);
      noteFailure(t, null, now);
      noteTries(t, null, now);
      choosePlace(t, p, now);
      audit().append(t, { kind: 'backup', body: chosen(p) });
      tellPlace(t, p.label, before !== null && before.fingerprint !== p.fingerprint, now);
    });
    runner.forget();
    this.#superseded = false;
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
      this.#tested(ok ? null : 'set_damaged', mode);
      this.tellFiles();
      return ok;
    } catch (e) {
      // Not a word on the set: it was not tried.
      if (reasonOf(e) === 'busy' || reasonOf(e) === 'stopped') throw e;
      this.#p.log.error('restore.test', e);
      this.#tested(reasonOf(e) ?? 'failed', mode);
      return false;
    }
  }
  beginTest(set?: string, mode: TestMode = 'light'): void {
    this.#later(this.test(set, mode));
  }
  testState(): 'ok' | 'never' | 'failed' | 'drill_due' {
    if (this.#p.store().readTx((r) => testFailure(r)) !== null) return 'failed';
    if (this.#p.store().readTx((r) => lastTested(r)) === null) return 'never';
    return this.#drillLate() ? 'drill_due' : 'ok';
  }
  /** The owner hears of each drill that failed, as they wait for it, and of the weekly test once a day. */
  #tested(why: string | null, mode: TestMode): void {
    const { store, clock, runner } = this.#p;
    const now = clock.now();
    store().tx((t) => {
      if (testFailure(t) !== why) noteTestFailure(t, why, now);
      if (why === null) return;
      const since = mode === 'drill' ? now : now - 24 * HOUR;
      if (NOT_READ.includes(why)) {
        tellOnce(t, 'restore_test_not_read', since, now, SAYS[why as Why]);
        return;
      }
      const again = 'What is damaged is sent again with the next backup, within the hour.';
      const more = runner.sets().at(-1)?.damaged === 0 ? '' : again;
      tellOnce(t, 'restore_test_failed', since, now, more);
    });
    this.#said.say('restore_test', why === null ? 'ok' : 'failed', ...(why === null ? [] : [why]));
  }

  /**
   * Files that are damaged on this Mac, each once. Of what is right again a later damage is news, and so is that the
   * backup does not have a file after all.
   */
  tellFiles(): void {
    const { store, clock, runner } = this.#p;
    const here = runner.filesHere();
    if (here === null) return;
    store().tx((t) => {
      const told = toldFiles(t);
      const news = <T extends { sha256: string }>(files: T[], kind: 'lost' | 'here'): T[] =>
        files.filter((f) => told[f.sha256] !== kind);
      tellFiles(
        t,
        'backup_file_lost',
        news(here.lost, 'lost').map((f) => ({ ...f, since: 0 })),
        clock.now(),
      );
      tellFiles(t, 'backup_file_damaged', news(here.toPutBack, 'here'), clock.now());
      const next: Told = {
        ...(here.ofRun ? {} : told),
        ...Object.fromEntries(here.lost.map((f) => [f.sha256, 'lost'])),
        ...Object.fromEntries(here.toPutBack.map((f) => [f.sha256, 'here'])),
      };
      noteTold(t, next, clock.now());
    });
  }
  /** A file that waits for its good copy; what failed twice waits for the next run, or for the owner. */
  #mayPutBack(): boolean {
    const { toPutBack, inVain } = this.#p.runner.countHere();
    return toPutBack > inVain;
  }
  /** Of Xinu Host: the owner gives up on so many files that are lost. */
  async letGo(files: number): Promise<void> {
    await this.#p.runner.letGo(files);
    this.#say();
  }
  /** What each run does by itself, when the owner asks for it or an hour is over. */
  async putBack(): Promise<number> {
    const count = await this.#p.runner.putBack();
    this.#say();
    return count;
  }
  beginPutBack(): void {
    this.#later(this.putBack().catch((e: unknown) => this.#p.log.error('backup.put_back', e)));
  }
  /** What the last run or test found on this Mac. */
  filesHere(): FilesHere | null {
    return this.#p.runner.filesHere();
  }

  /** Rule 34. */
  replaced(): void {
    this.#superseded = true;
    const at = this.#p.store().readTx((r) => placeOf(r)?.at ?? 0);
    this.#p.store().tx((t) => tellOnce(t, 'backup_superseded', at, this.#p.clock.now()));
  }
  /** Rule 34, on the side of the copy that goes on. */
  twinSeen(at: number): void {
    this.#p.store().tx((t) => tellOnce(t, 'backup_second_copy_there', at, this.#p.clock.now()));
  }

  // -- Jobs

  nightly(): void {
    if (this.#configured() && !this.running) this.begin('nightly');
  }

  beginHousekeeping(): void {
    this.#later(this.housekeeping().catch((e: unknown) => this.#p.log.error('backup.housekeeping', e)));
  }
  weekly(): void {
    if (this.#configured() && this.newestToTest() !== null) this.beginTest();
  }

  /** Each hour: whether the place is there, what is late, what must go, and what the owner has to hear. */
  async housekeeping(): Promise<void> {
    if (!this.#configured() || this.running || this.isBringing) return;
    const was = this.#last();
    const at = await this.#look();
    this.#say();
    if (at !== null && this.#mayTry()) {
      const due = this.#due();
      const newest = this.#p.runner.sets().at(-1);
      const again = was !== null || this.#isOlder(DUE_MS) || (newest !== undefined && newest.damaged > 0);
      if (again || due) this.begin(due && !again ? 'pre_prune' : 'nightly');
      else if (this.#mayPutBack()) this.beginPutBack();
    }
    this.#tell(at?.sameVolumeAsData === true);
  }

  /** Null when it is not there. */
  async #look(): Promise<Awaited<ReturnType<Destination['stat']>> | null> {
    let why: Why = 'destination_missing';
    try {
      const at = await this.#p.destination()?.stat();
      if (at?.present === true) return at;
    } catch (e) {
      why = whyOf(e);
      this.#p.log.error('backup.stat', e);
    }
    this.#note(why);
    // When it is back, the next look is the next try.
    this.#tried(null);
    return null;
  }

  /**
   * Whether a set must go soon that holds what was purged. A new one is made first, and with it the old one goes. When
   * there is a new one already, the old one waits for its day and not for more new ones.
   */
  #due(): boolean {
    const { deleteBy, waitsForNewSet } = this.#p.runner.olderSets();
    return deleteBy !== null && deleteBy - (waitsForNewSet ? AHEAD_MS : 0) <= this.#p.clock.now();
  }

  #tell(sameDisk: boolean): void {
    const { store, clock, runner } = this.#p;
    const now = clock.now();
    const { deleteBy, waitsForNewSet, count } = runner.olderSets();
    store().tx((t) => {
      const place = placeOf(t);
      if (place === null) return;
      const day = (at: number): string => dayInWords(at, ownerZone(t));
      const why = lastFailure(t) as Why | null;
      const good = lastGoodAt(t);
      const since = goodBefore(t, now);
      // Without one that counts the first failure is told at once. A place chosen in the future was chosen by a wrong clock.
      const chosen = place.at > now ? now - DUE_MS : place.at;
      const by = toldBy(since ?? chosen, now) ?? (since === null ? chosen : null);
      if (why !== null && by !== null) {
        const last = good === null || since === null ? '' : `The last good one is of ${day(good)}. `;
        tellOnce(t, 'backup_failed', by, now, `${last}${SAYS[why]}`);
      }
      if (sameDisk) tellOnce(t, 'backup_same_disk', place.at, now);
      if (waitsForNewSet && deleteBy !== null && deleteBy <= now)
        tellOnce(t, 'backup_sets_stale', deleteBy, now, count === 1 ? 'It is one.' : `They are ${count}.`);
      const drill = drillDueAt(t);
      if (drill !== null && drill <= now) tellOnce(t, 'restore_drill_due', drill, now);
    });
  }

  // -- How it is

  #configured(): boolean {
    return this.#p.store().readTx((r) => placeOf(r)) !== null;
  }
  /** A last good set in the future counts as late too: the clock was wrong when it was made, or is now. */
  #isOlder(ms: number): boolean {
    const now = this.#p.clock.now();
    const good = this.#p.store().readTx((r) => lastGoodAt(r));
    return good === null || now - good > ms || good > now;
  }

  state(): BackupState {
    if (this.#superseded) return 'superseded';
    if (!this.#configured()) return 'not_configured';
    if (this.running) return 'running';
    const why = this.#last();
    if (why === 'destination_missing' || why === 'destination_full' || why === 'second_copy') return why;
    if (why !== null) return this.#p.runner.olderSets().waitsForNewSet ? 'prune_pending' : 'failed';
    if (this.#isOlder(LATE_MS)) return 'late';
    return this.#isDamaged() ? 'damaged' : 'ok';
  }
  #filesLost(): number {
    return this.#p.runner.countHere().lost;
  }
  /** What the owner can help with: what could not be put back, and without the key all of it. */
  #toPutBack(): number {
    const { toPutBack, inVain } = this.#p.runner.countHere();
    const why = this.#last();
    return why === 'not_configured' || why === 'other_key' ? toPutBack : inVain;
  }
  /** The newest set lacks something, or this Mac does and cannot help itself. */
  #isDamaged(): boolean {
    const { runner } = this.#p;
    return this.#filesLost() > 0 || this.#toPutBack() > 0 || (runner.sets().at(-1)?.damaged ?? 0) > 0;
  }
  #say(): void {
    const state = this.state();
    const why = this.#last();
    this.#said.say('backup', state, ...(why === null || state === 'running' ? [] : [why]));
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
    const why = this.#last();
    const untested = store().readTx((r) => testFailure(r));
    const [lost, toPutBack] = [this.#filesLost(), this.#toPutBack()];
    return {
      state,
      ...time('lastGoodAt', good),
      ...time('lastTestAt', tested),
      ...time('lastDrillAt', drill),
      ...time('drillDueAt', due),
      sets: runner
        .sets()
        .filter((s) => runner.isKnown(s.name))
        .map((s) => ({
          ...{ name: s.name, at: s.at, kept: s.kept !== null, stale: stale.has(s.name) },
          ...(s.damaged === 0 ? {} : { damaged: s.damaged }),
        })),
      ...(lost === 0 ? {} : { filesLost: lost }),
      ...(toPutBack === 0 ? {} : { filesToPutBack: toPutBack }),
      ...(why === null ? {} : { reason: SAYS[why] }),
      ...(untested === null ? {} : { testReason: saysOfTest(untested) }),
      destination:
        state === 'not_configured' || state === 'destination_missing' || state === 'destination_full'
          ? state
          : (why ?? 'ok'),
      ledger: this.#p.ledger(),
    };
  }

  /** For the screen of a purge (L12). */
  olderSets(): { count: number; deleteBy: number | null; waitsForNewSet: boolean } {
    return this.#p.runner.olderSets();
  }
  /**
   * The sets that hold what came at `since` and is removed now (L81, rule 34); null: none does. They go at `goBy` at the
   * earliest, and only once a newer one without it was read back, which takes a disk that is there. A set knows its time
   * to the second, so one of the same second counts: rather one too many than one that nobody names.
   */
  holding(since: number): { sets: number[]; goBy: number; isAway?: true } | null {
    const { runner, clock } = this.#p;
    const sets = runner
      .sets()
      .filter((s) => s.at + 1000 > since && runner.isKnown(s.name))
      .map((s) => s.at)
      .toReversed();
    const isAway = NOT_READ.includes(this.#last() ?? '');
    return sets.length === 0
      ? null
      : { sets, goBy: clock.now() + STALE_MS, ...(isAway ? { isAway: true as const } : {}) };
  }
  /** Rule 40, for the guard of L20a. */
  mayConnect(): NotYet | null {
    return this.#p.store().readTx((r) => mayConnectIn(r, this.#p.clock.now()));
  }
}

/** Why a run did not work. */
export type Why =
  | BackupTrouble
  | 'switched_off'
  | 'disk_low'
  | 'host_locked'
  | 'set_forged'
  | 'schema_newer'
  | 'format_newer'
  | 'failed';
const whyOf = (e: unknown): Why => {
  const why = reasonOf(e) ?? (e instanceof XinuError ? e.code : 'failed');
  return why in SAYS ? (why as Why) : 'failed';
};
/** When the last good set was made; null: there is none, or it is of the future, and nobody knows. */
const goodBefore = (r: Reader, now: number): number | null => {
  const good = lastGoodAt(r);
  return good === null || good > now ? null : good;
};

/** The disk is at fault, or a question of macOS that waits, and nobody knows anything against a backup. */
const NOT_READ: readonly string[] = ['destination_missing', 'destination_unreadable', 'destination_silent'];

/** Known before anything is copied, or over in a moment: the next look tries again. */
const COSTS_NOTHING: readonly Why[] = [
  ...(['busy', 'stopped', 'not_configured', 'destination_missing'] as const),
  ...(['switched_off', 'host_locked', 'disk_low', 'restore_open'] as const),
];

/** What waits for no second night. */
const AT_ONCE: Partial<Record<Why, NoticeCode>> = {
  copy_damaged: 'backup_data_damaged',
  home_damaged: 'backup_data_damaged',
  second_copy: 'backup_second_copy',
  switched_off: 'backup_off',
};

/** `failed`: the sentence of a run speaks of the log of a run. */
const saysOfTest = (why: string): string =>
  why === 'set_damaged' || !(why in SAYS)
    ? 'The last backup did not open as it was written. What is damaged is sent again with the next one, within the hour.'
    : SAYS[why as Why];

/** What stands behind the notice that no backup worked. */
const SAYS: Record<Why, string> = {
  busy: 'Something else was under way each time. It is tried again each hour.',
  not_configured: 'The recovery key is not on this Mac. Open Xinu Host.',
  destination_missing:
    'The backup disk is not connected. Connect it, and the next backup is made within the hour.',
  destination_full: 'The backup disk is full. Make room on it, or choose another folder in Xinu Host.',
  destination_unreadable:
    'The backup disk could not be read or written, so nothing there was deleted. Look for a question of macOS on the screen of the Mac, or connect the disk again.',
  destination_silent:
    'The backup disk does not answer. macOS may be asking for permission on the screen of the Mac.',
  other_key: 'The folder holds backups under another recovery key. Choose another folder in Xinu Host.',
  superseded: 'Another Mac has taken over from this one.',
  second_copy: 'A second copy of this Mac makes backups in the same place.',
  snapshot_slow: 'The Mac was too busy to copy its data. It is tried again by itself.',
  copy_damaged:
    'The data on this Mac does not pass its check. The backups made before are good: restore the newest in Xinu Host.',
  home_damaged:
    'The history of the files of the bots is damaged on this Mac. The backups made before are good: restore the newest in Xinu Host.',
  blob_missing: 'Stored files went away while they were copied. It is tried again by itself.',
  not_as_written: 'The backup disk does not keep what is written to it. Use another disk.',
  restore_open: 'A copy is on its way back to this computer. Backups begin again when it is in place.',
  stopped: 'It was stopped before its end. It is tried again each hour.',
  switched_off: 'Backups are turned off. Turn them on in Xinu Host, under Permissions.',
  host_short:
    'This computer is short of memory, and other work on it goes first. It is tried again each hour.',
  disk_low: 'This Mac has too little free space to copy its data. Make room on it.',
  host_locked: 'The Mac is locked since it was started. Sign in there once.',
  set_forged:
    'The folder holds something that was not made with your recovery key. Choose another folder in Xinu Host.',
  schema_newer: 'The folder holds backups of a newer Xinu Bot. Update Xinu Host.',
  format_newer: 'The folder holds backups of a newer Xinu Bot. Update Xinu Host.',
  failed: 'It failed for a reason that only the log on the Mac names. It is tried again by itself.',
};
