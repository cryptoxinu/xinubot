import type { Clock } from '../ports.ts';
import type { Logger } from '../log.ts';

const EVERY_MS = 10_000;

/** Refused calls of strangers: one line of the log in ten seconds, with their counts (rule 7). */
export class Failures {
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #counts = new Map<string, number>();
  #timer: { cancel(): void } | null = null;

  constructor(clock: Clock, log: Logger) {
    this.#clock = clock;
    this.#log = log;
  }

  /** `why` is a word of ours, never something from the request. */
  add(why: string): void {
    this.#counts.set(why, (this.#counts.get(why) ?? 0) + 1);
    this.#timer ??= this.#clock.setTimer(EVERY_MS, () => this.#tell());
  }

  #tell(): void {
    this.#timer = null;
    if (this.#counts.size > 0) this.#log.info('gateway.refused', Object.fromEntries(this.#counts));
    this.#counts.clear();
  }

  close(): void {
    this.#timer?.cancel();
    this.#tell();
  }
}
