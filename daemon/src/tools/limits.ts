import { withDeadline } from '../clock.ts';
import { EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';

/** The call was over before this part of it began, so nothing came of it. `why` is null when the owner stopped it. */
export class NeverBegun extends EffectNotApplied {
  readonly why: XinuError | null;
  constructor(why: XinuError | null) {
    super('it was over before it began');
    this.why = why;
  }
}
/** The owner stopped it while it ran. */
export class Stopped extends Error {}

/**
 * Right before a step outside. After a stop, or once the time of the call is over, nothing new goes out; what threw this
 * has done nothing yet.
 */
export function requireGoing({ stopping, signal }: { stopping: AbortSignal; signal: AbortSignal }): void {
  if (stopping.aborted || signal.aborted) throw new NeverBegun(null);
}

/** Whoever is stopped does not wait for `work` any more, which goes on for whoever else needs it. */
export async function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const over = new AbortController();
  const stop = new Promise<never>((_, reject) => {
    const end = (): void => reject(new NeverBegun(null));
    if (signal.aborted) end();
    else signal.addEventListener('abort', end, { once: true, signal: over.signal });
  });
  try {
    return await Promise.race([work, stop]);
  } finally {
    over.abort();
  }
}

/**
 * The time and the signal of one call. Its clock runs from the start and stops for nothing but `outside`, the wait for
 * other calls. So whatever is done for the call counts, also what nobody thought of here: finding the tool, its facts,
 * the policy, the proposal, the question to the owner and the tool itself.
 */
export class CallLimits {
  readonly #clock: Clock;
  readonly #stop: AbortSignal;
  readonly #over = new AbortController();
  readonly #began: number;
  #ms: number;
  #outside = 0;

  constructor(clock: Clock, stop: AbortSignal, ms: number) {
    this.#clock = clock;
    this.#stop = stop;
    this.#ms = ms;
    this.#began = clock.now();
  }

  /** The time of `work` does not count. */
  async outside<T>(work: () => Promise<T>): Promise<T> {
    const from = this.#clock.now();
    try {
      return await work();
    } finally {
      this.#outside += this.#clock.now() - from;
    }
  }

  /** The whole time, once the operation is known. What was used stays used. */
  allow(ms: number): void {
    this.#ms = ms;
  }

  /**
   * Between the look at the signal and the time and the start of `work` there is no pause (rule 19). `given` stands in
   * place of the signal of the run.
   */
  async run<T>(work: (signal: AbortSignal) => Promise<T>, given = this.#stop): Promise<T> {
    const signal = AbortSignal.any([given, this.#over.signal]);
    const late = (): XinuError => new XinuError('timeout', `it took longer than ${this.#ms / 1000} seconds`);
    if (given.aborted) throw new NeverBegun(null);
    const left = this.#ms - (this.#clock.now() - this.#began - this.#outside);
    if (left <= 0) throw new NeverBegun(late());
    const done = new AbortController();
    const cut = new Promise<never>((_, reject) => {
      given.addEventListener('abort', () => reject(new Stopped()), { once: true, signal: done.signal });
    });
    try {
      return await withDeadline(this.#clock, left, Promise.race([work(signal), cut]), late);
    } catch (e) {
      // Whatever still runs hears that nobody waits for it.
      this.#over.abort();
      throw e;
    } finally {
      done.abort();
    }
  }
}
