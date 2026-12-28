import { othersFirst, pause } from '../clock.ts';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import type { Host } from '../host.ts';
import { openOf } from '../store/index.ts';
import type { Tx } from '../store/index.ts';
import type { Other } from '../vault/elsewhere.ts';
import { leftOf } from '../vault/space-scan.ts';
import { type Held, type WithdrawParts, again, isLate } from '../vault/withdraw-files.ts';
import { type Job, allJobs, areThere, begin, end, goneOf, keep, wordsOfJob } from '../vault/withdraw-job.ts';
import { type Rewritten, Slowly, type Step } from '../vault/withdraw-slowly.ts';
import { endSpace } from '../vault/withdraw-space.ts';
import type { Withdrawals, Withdrawn } from '../vault/withdraw.ts';

FAULT: defineFaultPoints('withdrawal', ['withdrawal.slice', 'withdrawal.last_slice']);

/** So long at most one slice works before it is stored. The step that it is at is done to its end. */
const SLICE_MS = 12;
/** Between two slices whatever else waits has its turn. */
const PAUSE_MS = 8;
/** What failed is tried again after this time, and then after a longer one each time. */
const [FIRST_RETRY_MS, LONGEST_RETRY_MS] = [1_000, 60_000];

interface CleaningOptions {
  host: () => Host;
  parts: WithdrawParts;
  withdrawals: Withdrawals;
  /** Writes one message or answer of the owner anew. */
  write: (t: Tx, one: Rewritten) => void;
  /** The end of one, for the audit, the ledger and the apps. */
  tell: (t: Tx, done: Withdrawn, job: Job) => void;
}

/**
 * Takes a value out of a long history behind the message that brought it (L80b, rule 27e): one value after another, each
 * in slices, and what a stop left at the next start.
 */
export class Cleaning {
  readonly #o: CleaningOptions;
  readonly #slowly: Slowly;
  /** For each one that is not done: how often its words were left where they can be ordinary ones. */
  readonly #over = new Map<string, Promise<number>>();
  /** What keeps the words of the last daemon out of everything until its work goes on. */
  readonly #early = new Map<string, () => void>();
  #line: Promise<unknown> = Promise.resolve();
  readonly #end = new AbortController();

  constructor(o: CleaningOptions) {
    this.#o = o;
    const isKept = (text: string, at: { start: number; end: number }, thread: string): boolean =>
      o.parts.redactor().isKept(text, at, thread);
    this.#slowly = new Slowly(o.parts, o.withdrawals.files, { isKept, write: o.write });
  }

  /** In the transaction that stores the message. The work begins after it. */
  add(t: Tx, job: Job, others: readonly Other[], held: Held): void {
    begin(t, job, others, this.#o.host().clock.now());
    openOf(t).afterCommit.push(() => this.#go(job, held));
  }
  /** Before anything works: no run gets to see the words, or repeats them. */
  wake(): void {
    for (const job of this.#left())
      this.#early.set(job.tombstone, this.#o.withdrawals.withhold(wordsOfJob(job)).release);
  }
  resume(): void {
    for (const job of this.#left()) if (!this.#over.has(job.tombstone)) this.#go(job, null);
  }
  /** Once that one is done. */
  over(tombstone: string): Promise<number> {
    return this.#over.get(tombstone) ?? Promise.resolve(0);
  }
  /** What is not done goes on at the next start. */
  stop(): void {
    this.#end.abort();
  }

  #left(): Job[] {
    return this.#o.host().store.readTx(allJobs);
  }
  #go(job: Job, held: Held | null): void {
    const done = this.#line.then(() => this.#untilDone(job, held));
    this.#line = done;
    this.#over.set(job.tombstone, done);
    void done.then(() => this.#over.delete(job.tombstone));
  }
  /** It never throws. What fails is tried again, and until then the words stay withheld. */
  async #untilDone(job: Job, first: Held | null): Promise<number> {
    const { clock, log } = this.#o.host();
    const { withdrawals } = this.#o;
    let held = first;
    for (let wait = FIRST_RETRY_MS; !this.#end.signal.aborted; wait = Math.min(wait * 2, LONGEST_RETRY_MS)) {
      try {
        // What a slice did that was not stored has to be done again, so what is stored of the job counts.
        const stored = this.#left().find((x) => x.tombstone === job.tombstone);
        if (stored === undefined) return 0;
        Object.assign(job, stored);
        const gone = this.#o.host().store.readTx((r) => goneOf(r, job.values));
        job.values = job.values.filter((v) => !gone.has(v.item));
        if (held === null || gone.size > 0) {
          const next = await withdrawals.hold(wordsOfJob(job), undefined, job.tombstone);
          held?.release();
          held = next;
        }
        this.#early.get(job.tombstone)?.();
        this.#early.delete(job.tombstone);
        return await this.#clean(job, held);
      } catch (e) {
        if (this.#end.signal.aborted) break;
        if (!isLate(e)) log.error('vault.withdrawal', e, { tombstone: job.tombstone });
        const before = held;
        // Looked for once more, as some of it is gone by now.
        held = null;
        await pause(clock, isLate(e) ? PAUSE_MS : wait, this.#end.signal);
        if (before !== null) this.#early.set(job.tombstone, before.release);
      }
    }
    return 0;
  }

  async #clean(job: Job, held: Held): Promise<number> {
    const { store } = this.#o.host();
    const { withdrawals, parts } = this.#o;
    for await (const steps of this.#slowly.steps(job, held)) await this.#inSlices(job, steps);
    const left = await leftOf(store, job.space, held.reach);
    this.#mustGoOn();
    store.tx((t) => {
      if (!areThere(t, job)) throw again();
      endSpace({ ...this.#slowly.partsOf(t, job), stays: job.stays });
      const { memory } = held;
      if (memory !== null && memory.named.length > 0) parts.purger().begin(t, memory, false);
      const { seqs, reworded, threads, from, tombstone } = job;
      // The owner has said meanwhile that all of it is no secret, and nothing was changed.
      const isNothing = job.values.length === 0 && seqs.length + reworded.length === 0;
      if (!isNothing)
        this.#o.tell(t, { seqs, reworded, threads, from: from ?? Infinity, tombstone, left }, job);
      end(t, job);
      const { db, afterCommit } = openOf(t);
      // What the log of the database still holds of the words goes as well.
      afterCommit.push(() => db.exec('PRAGMA wal_checkpoint(TRUNCATE)'));
      FAULT: fault('withdrawal.last_slice');
    });
    withdrawals.done(held, job.threads);
    return left;
  }

  async #inSlices(job: Job, steps: Iterable<Step>): Promise<void> {
    const { store, clock } = this.#o.host();
    const all = steps[Symbol.iterator]();
    let next = all.next();
    while (next.done !== true) {
      this.#mustGoOn();
      store.tx((t) => {
        if (!areThere(t, job)) throw again();
        const from = clock.elapsed();
        while (next.done !== true && clock.elapsed() - from < SLICE_MS) {
          next.value(t);
          next = all.next();
        }
        keep(t, job);
      });
      FAULT: fault('withdrawal.slice');
      await othersFirst();
      await pause(clock, PAUSE_MS, this.#end.signal);
    }
  }
  #mustGoOn(): void {
    if (this.#end.signal.aborted) throw again();
  }
}
