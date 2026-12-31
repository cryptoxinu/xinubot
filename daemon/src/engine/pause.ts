import { heldWords } from '../host/power.ts';
import { hostState } from '../host/state.ts';
import { type Tx, openOf } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { cancelActive } from './cancel.ts';
import { noteUnchecked } from './health.ts';
import { GRACE_MS, PARK_MS } from './lease.ts';
import { holdAll } from './owner-dispatch.ts';
import { isResumable, requireResumable } from './registry.ts';
import {
  EXPECTED_BACK,
  HELD_BY,
  type Holder,
  type Reader,
  WAY_BACK,
  expectedBackAt,
  holderOf,
  holdsOf,
  isParking,
  isPaused,
  meta,
  readAction,
} from './rows.ts';
import type { PauseSwitch as PauseParts } from './types.ts';

const setPaused = (t: Tx, value: '0' | '1'): void =>
  void t.prepare("UPDATE meta SET value = ? WHERE key = 'paused'").run([value]);

/** Null takes it away. */
function setExpectedBack(t: Tx, at: number | null, now: number): void {
  t.prepare('DELETE FROM meta WHERE key = ?').run([EXPECTED_BACK]);
  if (at !== null)
    t.prepare('INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)').run([
      EXPECTED_BACK,
      String(at),
      now,
    ]);
}

const putHold = (t: Tx, holder: Holder, by: string, now: number): void =>
  void t
    .prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run([`${HELD_BY}${holder}`, by, now]);
const dropHold = (t: Tx, holder: Holder): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([`${HELD_BY}${holder}`]);
/** Those that name the time at which the Mac is back. */
const NAMES_A_TIME: ReadonlySet<Holder> = new Set(['update', 'restart']);

/** How long a barrier stands on the word of `begin` alone, when no switch is written after it. */
const UNWRITTEN_MS = 5000;

/**
 * Stops everything, and lets it go on (SEC-127). It has three parts so that the switch commits together with the
 * operation of the owner that asked for it: written apart, a crash between the two would make a repeat do it twice.
 */
export class PauseSwitch implements PauseParts {
  readonly #e: Engine;
  /** When the pause was asked for: its two seconds run from there. */
  #began: number | null = null;
  #calls = 0;
  /** Who asked for the pause that the disk did not take. */
  #held: string | null = null;

  constructor(e: Engine) {
    this.#e = e;
  }

  /**
   * The barrier in memory comes first: a dispatch that has just committed reads it once more before it calls the
   * outside. Without a `write` it goes back to what the store says, at the latest after five seconds.
   */
  begin(): void {
    this.#e.paused = true;
    this.#began = this.#e.clock.now();
    this.#later();
  }

  get isHeld(): boolean {
    return this.#held !== null;
  }

  hold(by: string): void {
    const e = this.#e;
    e.paused = true;
    if (this.#held === null) e.markPaused();
    this.#held = by;
    this.#later();
  }

  write(t: Tx, on: boolean, by: string, expectedBackAt?: number): void {
    const { afterCommit, afterRollback } = openOf(t);
    const agree = (): void => this.#agree();
    // One that is held in memory is the owner's, so nobody else ends it, whatever hold of their own they write.
    if (holderOf(by) === 'owner') afterCommit.push(() => this.#forget());
    afterCommit.push(agree);
    afterRollback.push(agree);
    if (on) this.#hold(t, by, expectedBackAt);
    else this.#letGo(t, by);
  }

  #hold(t: Tx, by: string, expectedBackAt: number | undefined): void {
    const e = this.#e;
    const now = e.clock.now();
    e.paused = true;
    const holder = holderOf(by);
    const before = holdsOf(t);
    // A pause of which nobody was known is the owner's, and stays theirs beside this one.
    for (const h of before) putHold(t, h.holder, h.by, now);
    const isNew = !before.some((h) => h.holder === holder);
    putHold(t, holder, by, now);
    // The update is over with this one, which waits for the owner.
    if (by === WAY_BACK) dropHold(t, 'update');
    // A time that is no use never stands in the way of a pause.
    const known = Number.isSafeInteger(expectedBackAt) && Number(expectedBackAt) > now;
    const back = known ? Number(expectedBackAt) : null;
    const isMoved = back !== null && meta(t, EXPECTED_BACK) !== String(back);
    if (isMoved || before.length === 0) setExpectedBack(t, back, now);
    if (before.length === 0) {
      setPaused(t, '1');
      holdAll(e, t, by === 'update' ? 'restart' : 'pause');
      noteUnchecked(t);
    }
    // In the moment of the commit, as a run that went on would read that Xinu Bot is paused, and say so to the owner.
    if (isParking(t)) {
      e.workers.noteParking(t);
      afterCommitOf(t, () => void e.workers.parkAll());
    }
    if (isNew || isMoved) this.#say(t, 'pause', by);
  }

  #letGo(t: Tx, by: string): void {
    const e = this.#e;
    const holder = holderOf(by);
    const before = holdsOf(t);
    // Whoever says "Resume" hears why not, also when it is another one that holds everything.
    if (holder === 'owner' && before.length > 0) requireResumable(t);
    if (!before.some((h) => h.holder === holder)) return;
    const now = e.clock.now();
    const left = before.filter((h) => h.holder !== holder);
    if (holder !== 'owner' && left.length === 0 && !isResumable(t)) {
      // Something else speaks against it, such as a restore that nobody has read. That ends with the word of the owner.
      dropHold(t, holder);
      putHold(t, 'owner', by, now);
      if (NAMES_A_TIME.has(holder)) setExpectedBack(t, null, now);
      return e.log.info('engine.pause_is_owners', { by });
    }
    dropHold(t, holder);
    if (NAMES_A_TIME.has(holder) && !left.some((h) => NAMES_A_TIME.has(h.holder)))
      setExpectedBack(t, null, now);
    if (left.length === 0) {
      setExpectedBack(t, null, now);
      setPaused(t, '0');
      // Only a machine update keeps the undo clock on work already ordered.
      holdAll(e, t, before.some((h) => h.by === 'update') ? 'restart' : 'pause');
    }
    this.#say(t, 'resume', by);
  }

  /** The switch works also when the audit log does not. `by` of the event: who holds it now, or who let the last hold go. */
  #say(t: Tx, kind: 'pause' | 'resume', by: string): void {
    const back = expectedBackAt(t, this.#e.clock.now());
    const at = kind === 'pause' && back !== null ? { expectedBackAt: back } : {};
    this.#e.trail.note(t, { kind, body: { by, ...at } });
    const [first] = holdsOf(t);
    if (first === undefined) return void t.append({ type: 'system.resumed', payload: { by } });
    const payload = {
      by: kind === 'pause' ? by : first.by,
      ...(back === null ? {} : { nextExpectedAt: back }),
    };
    t.append({ type: 'system.paused', payload });
  }

  stillHeld(r: Reader): string | null {
    const words = holdsOf(r).map((h) =>
      h.holder === 'owner' && !DEVICE.test(h.by)
        ? WAITS
        : h.holder === 'power'
          ? heldWords(hostState(r, 'power'))
          : HOLDS[h.holder],
    );
    if (this.#e.host.room === 'none') words.push(FULL_DISK);
    return words.length === 0 ? null : words.join(' ');
  }

  /**
   * After the commit, after each repeat and after a transaction that failed. It follows the switch as it is committed and
   * nothing that its caller remembers: a repeat may be older than the last change. When it resolves with the switch on,
   * nothing goes out any more, and that stays so over a restart. A resume sends nothing: what was held stays held until the
   * owner says "Send now".
   */
  async after(): Promise<void> {
    const e = this.#e;
    const from = this.#began ?? e.clock.now();
    this.#began = null;
    this.#agree();
    if (!this.#stands()) {
      e.goOnParked();
      return e.queue.pulse();
    }
    const key = `pause:${++this.#calls}`;
    const parks = e.store.readTx(isParking);
    // A full disk takes no word of who is stopped either. What else ends with them ends when the pause is written.
    const stops = (): Promise<unknown> =>
      this.isHeld ? e.workers.stopAll({ state: 'cancelled', reason: 'pause' }) : cancelActive(e, 'pause');
    const stopped = parks ? e.workers.parkAll() : stops();
    const ended = Promise.all([stopped, e.effects.waitForEngines()]);
    await Promise.race([ended, e.sleep(key, from + (parks ? PARK_MS : GRACE_MS) - e.clock.now())]);
    e.wakes.clear(key);
    if (!this.#stands() || this.isHeld) return;
    if (parks) e.workers.leaveParked();
    leaveInFlight(e, 'pause');
    e.store.tx((t) => e.leases.endAll(t));
  }

  async set(on: boolean, by: string, expectedBackAt?: number): Promise<void> {
    if (on) this.begin();
    this.#e.store.tx((t) => this.write(t, on, by, expectedBackAt));
    await this.after();
  }

  #stands(): boolean {
    return this.isHeld || this.#e.store.readTx(isPaused);
  }

  /** It is written now, or the owner has ended it. */
  #forget(): void {
    if (this.#held === null) return;
    this.#held = null;
    this.#e.forgetMark();
  }

  /** What was held is tried again until the disk takes it. */
  #retry(): void {
    const [e, by] = [this.#e, this.#held];
    if (by === null) return this.#agree();
    try {
      e.store.tx((t) => this.write(t, true, by));
    } catch (error) {
      e.log.error('engine.pause', error);
      return this.#later();
    }
    this.after().catch((error: unknown) => e.log.error('engine.pause', error));
  }

  /** The barrier is what the store says. While that cannot be read it stays up. */
  #agree(): void {
    const e = this.#e;
    try {
      e.paused = this.#stands();
      if (this.isHeld) this.#later();
      else e.wakes.clear(UNWRITTEN);
    } catch (error) {
      e.paused = true;
      e.log.error('engine.pause', error);
      this.#later();
    }
    if (!e.paused) e.queue.pulse();
  }

  #later(): void {
    this.#e.wakes.set(UNWRITTEN, this.#e.clock.now() + UNWRITTEN_MS, () => this.#retry());
  }
}
const UNWRITTEN = 'pause.unwritten';
const afterCommitOf = (t: Tx, fn: () => void): void => void openOf(t).afterCommit.push(fn);

/** What the owner hears of each when they let go of their own. */
const HOLDS: Readonly<Record<Exclude<Holder, 'power'>, string>> = {
  owner: 'Your own pause still stands.',
  update: 'A new version is being put in place, and everything goes on when that is done.',
  restart: 'The Mac is about to be restarted. “Do not restart it” lets everything go on now.',
};
const DEVICE = /^(dev_|host$)/;
/** After a restore, a way back, or a hold that had passed to the owner. */
const WAITS = 'Everything waits until you choose “Resume”.';
const FULL_DISK = 'The disk is full, and nothing new begins until there is room.';

/** What the engine itself sends and has no answer yet. Its result is looked up after the resume. */
function leaveInFlight(e: Engine, reason: string): void {
  e.store.tx((t) => {
    for (const id of e.effects.enginesUnderWay())
      if (readAction(t, id).state === 'dispatched') e.states.unconfirm(t, id, reason, null);
  });
}
