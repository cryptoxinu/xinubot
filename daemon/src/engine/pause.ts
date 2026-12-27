import { type Tx, openOf } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { cancelActive } from './cancel.ts';
import { noteUnchecked } from './health.ts';
import { GRACE_MS, PARK_MS } from './lease.ts';
import { holdAll } from './owner-dispatch.ts';
import { requireResumable } from './registry.ts';
import {
  EXPECTED_BACK,
  OF_AN_UPDATE,
  OF_THE_HOST,
  PAUSED_BY,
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

/** Who paused last. What paused the system by itself lets go only of its own pause. */
function setPausedBy(t: Tx, by: string | null, now: number): void {
  t.prepare('DELETE FROM meta WHERE key = ?').run([PAUSED_BY]);
  if (by !== null)
    t.prepare('INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)').run([PAUSED_BY, by, now]);
}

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

  write(t: Tx, on: boolean, by: string, expectedBackAt?: number): void {
    const e = this.#e;
    const now = e.clock.now();
    // A time that is no use never stands in the way of a pause.
    const known = on && Number.isSafeInteger(expectedBackAt) && Number(expectedBackAt) > now;
    const back = known ? Number(expectedBackAt) : null;
    const { afterCommit, afterRollback } = openOf(t);
    const agree = (): void => this.#agree();
    afterCommit.push(agree);
    afterRollback.push(agree);
    if (on) e.paused = true;
    const turns = isPaused(t) !== on;
    if (turns && !on) requireResumable(t);
    // An update, or the host itself, pauses a system that may stand already: that pause stays the owner's.
    const isOwners = !OF_AN_UPDATE.has(by) && !OF_THE_HOST.has(by);
    if (turns || (on && isOwners)) setPausedBy(t, on ? by : null, now);
    // In the moment of the commit, as a run that went on would read that Xinu Bot is paused, and say so to the owner.
    if (on && isParking(t)) afterCommit.push(() => void e.workers.parkAll());
    if (!turns && (back === null || meta(t, EXPECTED_BACK) === String(back))) return;
    setExpectedBack(t, back, now);
    if (turns) {
      setPaused(t, on ? '1' : '0');
      // Also on a resume, for what was approved meanwhile: a resume sends nothing.
      holdAll(e, t);
      if (on) noteUnchecked(t);
    }
    // The switch works also when the audit log does not.
    e.trail.note(t, {
      kind: on ? 'pause' : 'resume',
      body: { by, ...(back === null ? {} : { expectedBackAt: back }) },
    });
    if (on)
      t.append({
        type: 'system.paused',
        payload: { by, ...(back === null ? {} : { nextExpectedAt: back }) },
      });
    else t.append({ type: 'system.resumed', payload: { by } });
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
    const stopped = parks ? e.workers.parkAll() : cancelActive(e, 'pause');
    const ended = Promise.all([stopped, e.effects.waitForEngines()]);
    await Promise.race([ended, e.sleep(key, from + (parks ? PARK_MS : GRACE_MS) - e.clock.now())]);
    e.wakes.clear(key);
    if (!this.#stands()) return;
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
    return this.#e.store.readTx(isPaused);
  }

  /** The barrier is what the store says. While that cannot be read it stays up. */
  #agree(): void {
    const e = this.#e;
    try {
      e.paused = this.#stands();
      e.wakes.clear(UNWRITTEN);
    } catch (error) {
      e.paused = true;
      e.log.error('engine.pause', error);
      this.#later();
    }
    if (!e.paused) e.queue.pulse();
  }

  #later(): void {
    this.#e.wakes.set(UNWRITTEN, this.#e.clock.now() + UNWRITTEN_MS, () => this.#agree());
  }
}
const UNWRITTEN = 'pause.unwritten';

/** What the engine itself sends and has no answer yet. Its result is looked up after the resume. */
function leaveInFlight(e: Engine, reason: string): void {
  e.store.tx((t) => {
    for (const id of e.effects.enginesUnderWay())
      if (readAction(t, id).state === 'dispatched') e.states.unconfirm(t, id, reason, null);
  });
}
