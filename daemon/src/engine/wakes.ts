import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';

/** Every moment the engine waits for, on one timer of the platform: that of the earliest. */
export class Wakes {
  readonly #clock: Clock;
  readonly #log: Pick<Logger, 'error'>;
  readonly #due = new Map<string, { at: number; fn: () => void }>();
  #timer: { at: number; cancel(): void } | null = null;
  #closed = false;

  constructor(clock: Clock, log: Pick<Logger, 'error'>) {
    this.#clock = clock;
    this.#log = log;
  }

  /** Calls `fn` at that time, once. A second call with the same key replaces the first; null takes it away. */
  set(key: string, at: number | null, fn: () => void): void {
    if (this.#closed) return;
    if (at === null) this.#due.delete(key);
    else this.#due.set(key, { at, fn });
    this.#arm();
  }

  clear(key: string): void {
    if (this.#due.delete(key)) this.#arm();
  }

  close(): void {
    this.#closed = true;
    this.#due.clear();
    this.#arm();
  }

  #arm(): void {
    const next = Math.min(...[...this.#due.values()].map((d) => d.at));
    if (this.#timer?.at === next) return;
    this.#timer?.cancel();
    this.#timer = null;
    if (next === Infinity) return;
    const timer = this.#clock.setTimer(Math.max(0, next - this.#clock.now()), () => this.#fire());
    this.#timer = { at: next, cancel: () => timer.cancel() };
  }

  #fire(): void {
    this.#timer = null;
    const now = this.#clock.now();
    const due = [...this.#due].filter(([, d]) => d.at <= now).sort(([, a], [, b]) => a.at - b.at);
    for (const [key] of due) this.#due.delete(key);
    for (const [key, d] of due) {
      try {
        d.fn();
      } catch (error) {
        // The others are due as well.
        this.#log.error('engine.wake', error, { wake: key });
      }
    }
    this.#arm();
  }
}
