import type { Engine } from './engine.ts';
import { sayLowDisk } from './disk.ts';
import { expireDue } from './expiry.ts';
import { isLimitUnread, signedAnew } from './go-on.ts';
import { isClosedSpace } from './registry.ts';
import { OF_ACTIVE, runsWhere } from './rows.ts';
import { periodsNow } from './periods.ts';
import type { Run } from './types.ts';
import { lookAtWords } from './word-waits.ts';

/** Runs at work at the same time. An engineering value, not a setting. */
const PLACES = 4;
/** So many of them for work that is not an answer to the owner: they never wait for their bots to be done (R-122). */
const PLACES_OF_OTHERS = 3;
const RETRY_MS = 5000;

/** The owner's answers first, then what a bot that answers them has asked of another one. */
const urgency = (r: Run): number => (r.source === 'owner' ? 2 : r.link !== undefined && r.attended ? 1 : 0);

/** The owner waits for these: for a run of theirs, or for the answer of a bot that such a run has asked. */
const isAwaited = (r: Run): boolean => r.source === 'owner' || (r.link === 'consult' && r.attended);

/**
 * Decides what goes on now. One pass reads the rows and does whatever is due; nothing is remembered between two, so a
 * lost call, a crash or a full disk loses nothing. It runs after a commit, a call or a timer, and never by itself.
 */
export class Queue {
  readonly #e: Engine;
  #open = false;
  #passing = false;
  #again = false;
  /** Something waits only for room or for a quieter host. */
  #blocked = false;
  readonly #recovered = new Map<string, Run>();

  constructor(e: Engine) {
    this.#e = e;
  }

  /** Runs that a start found at work. They go on first, each under its new generation. */
  recovered(run: Run): void {
    this.#recovered.set(run.id, run);
  }
  /** Whether it waits here for its place. */
  hasRecovered(runId: string): boolean {
    return this.#recovered.has(runId);
  }
  forget(runId: string): void {
    this.#recovered.delete(runId);
    this.#e.admission.forget(runId);
  }

  begin(): void {
    this.#open = true;
    this.pulse();
  }
  close(): void {
    this.#open = false;
  }

  pulse(): void {
    if (!this.#open) return;
    if (this.#passing) {
      this.#again = true;
      return;
    }
    this.#passing = true;
    queueMicrotask(() => {
      this.#pass()
        .catch((error: unknown) => {
          this.#e.log.error('engine.pass', error);
          this.#e.wakes.set('retry', this.#e.clock.now() + RETRY_MS, () => this.pulse());
        })
        .finally(() => {
          this.#passing = false;
          if (this.#again) {
            this.#again = false;
            this.pulse();
          }
        });
    });
  }

  roomChecked(): void {
    if (this.#blocked) this.pulse();
  }

  async #pass(): Promise<void> {
    const e = this.#e;
    expireDue(e);
    if (e.barrier) return;
    e.ownerDispatch.pass();
    e.lookups.pass();
    lookAtWords(e);
    if (e.store.readTx(isLimitUnread)) e.store.tx((t) => signedAnew(e, t));
    // Those that find no place now, because their space was closed or others came first, wait here for the next one.
    for (const run of [...this.#recovered.values()].sort((a, b) => urgency(b) - urgency(a))) {
      if (isClosedSpace(run.space) || !this.#hasPlace(run)) continue;
      e.workers.startRecovered(run, e.host.room !== 'enough');
      this.#recovered.delete(run.id);
    }
    this.#newPeriod();
    this.#resumeWaiting();
    await this.#startQueued();
  }

  /** At the start of a day or a month the legs under way get their claims for it, before those that wait for money. */
  #newPeriod(): void {
    const e = this.#e;
    if (e.store.readTx((r) => e.budget.isStale(r))) e.store.tx((t) => e.budget.renew(t));
    const next = e.store.readTx((r) => {
      const { day, month } = periodsNow(r, e.clock.now());
      return Math.min(day.to, month.to);
    });
    e.wakes.set('period', next > e.clock.now() ? next : null, () => this.pulse());
  }

  get #free(): boolean {
    return this.#e.workers.size < PLACES;
  }
  get #freeForOthers(): boolean {
    return this.#e.workers.others < PLACES_OF_OTHERS;
  }

  #hasPlace(run: Run): boolean {
    return this.#free && (isAwaited(run) || this.#freeForOthers);
  }

  #resumeWaiting(): void {
    const e = this.#e;
    const waiting = e.store.readTx((r) => runsWhere(r, `${OF_ACTIVE} state = 'needs_owner'`));
    // One look for all: what ends while they are looked at is due at once, and not left out.
    const now = e.clock.now();
    let next: number | null = null;
    for (const run of waiting) {
      if (isClosedSpace(run.space)) continue;
      if (!this.#hasPlace(run)) e.workers.lookAgain(run.id);
      else if (e.workers.resume(run.id, e.host.room !== 'enough')) continue;
      const until = run.waitUntil;
      if (until !== undefined && until > now) next = Math.min(next ?? Infinity, until);
    }
    e.wakes.set('waits', next, () => this.pulse());
  }

  async #startQueued(): Promise<void> {
    const e = this.#e;
    this.#blocked = false;
    const queued = (): Run[] =>
      e.store.readTx((r) =>
        runsWhere(
          r,
          `${OF_ACTIVE} state = 'queued' AND thread_id NOT IN (SELECT thread_id FROM runs WHERE state IN ('running', 'needs_owner'))`,
        ),
      );
    if (!this.#free || queued().length === 0) return;
    await e.host.read();
    // Read again: it may have been cancelled or paused meanwhile.
    const runs = queued().sort((a, b) => urgency(b) - urgency(a));
    for (const run of runs) {
      if (!this.#free || e.barrier) return;
      if (isClosedSpace(run.space)) continue;
      if (!isAwaited(run) && !this.#freeForOthers) continue;
      if (!e.admission.mayStart(run)) {
        this.#blocked = true;
        continue;
      }
      const lowDisk = e.host.room !== 'enough';
      if (e.workers.take(run.id, lowDisk) && lowDisk) e.store.tx((t) => sayLowDisk(t, run.threadId, run.id));
      e.admission.forget(run.id);
    }
  }
}
