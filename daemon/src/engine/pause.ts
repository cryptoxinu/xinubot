import { type Tx, openOf } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { cancelActive } from './cancel.ts';
import { noteUnchecked } from './health.ts';
import { GRACE_MS } from './lease.ts';
import { holdAll } from './owner-dispatch.ts';
import { isPaused, readAction } from './rows.ts';
import type { PauseSwitch as PauseParts } from './types.ts';

const setPaused = (t: Tx, value: '0' | '1'): void =>
  void t.prepare("UPDATE meta SET value = ? WHERE key = 'paused'").run([value]);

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

  write(t: Tx, on: boolean, by: string): void {
    const e = this.#e;
    const { afterCommit, afterRollback } = openOf(t);
    const agree = (): void => this.#agree();
    afterCommit.push(agree);
    afterRollback.push(agree);
    if (on) e.paused = true;
    if (isPaused(t) === on) return;
    setPaused(t, on ? '1' : '0');
    // Also on a resume, for what was approved meanwhile: a resume sends nothing.
    holdAll(e, t);
    if (on) noteUnchecked(t);
    audit(e, t, on ? 'pause' : 'resume', by);
    t.append({ type: on ? 'system.paused' : 'system.resumed', payload: { by } });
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
    if (!this.#stands()) return e.queue.pulse();
    const key = `pause:${++this.#calls}`;
    const ended = Promise.all([cancelActive(e, 'pause'), e.effects.waitForEngines()]);
    await Promise.race([ended, e.sleep(key, from + GRACE_MS - e.clock.now())]);
    e.wakes.clear(key);
    if (!this.#stands()) return;
    leaveInFlight(e, 'pause');
    e.store.tx((t) => e.leases.endAll(t));
  }

  async set(on: boolean, by: string): Promise<void> {
    if (on) this.begin();
    this.#e.store.tx((t) => this.write(t, on, by));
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

/** The switch works also when the audit log does not. */
function audit(e: Engine, t: Tx, kind: string, by: string): void {
  try {
    t.savepoint(() => e.audit.append(t, { kind, body: { by } }));
  } catch (error) {
    e.log.error('engine.audit', error);
    e.health.report(t, 'audit', 'critical', 'the record of what was done cannot be written');
  }
}
