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
 * The time and the signal of one call. Everything that is done for it counts: finding the tool, its facts, the policy
 * and the tool itself. Waiting for other calls or for the owner does not.
 */
export class CallLimits {
  readonly #clock: Clock;
  readonly #stop: AbortSignal;
  readonly #over = new AbortController();
  #ms: number;
  #used = 0;

  constructor(clock: Clock, stop: AbortSignal, ms: number) {
    this.#clock = clock;
    this.#stop = stop;
    this.#ms = ms;
  }

  /** The whole time, once the operation is known. What was used stays used. */
  allow(ms: number): void {
    this.#ms = ms;
  }

  /** Between the look at the signal and the time and the start of `work` there is no pause (rule 19). */
  async run<T>(work: (signal: AbortSignal) => Promise<T>, also?: AbortSignal): Promise<T> {
    const given = also === undefined ? this.#stop : AbortSignal.any([this.#stop, also]);
    const signal = AbortSignal.any([given, this.#over.signal]);
    const late = (): XinuError => new XinuError('timeout', `it took longer than ${this.#ms / 1000} seconds`);
    if (given.aborted) throw new NeverBegun(null);
    const left = this.#ms - this.#used;
    if (left <= 0) throw new NeverBegun(late());
    const began = this.#clock.now();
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
      this.#used += this.#clock.now() - began;
    }
  }
}
