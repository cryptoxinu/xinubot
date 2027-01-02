import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';

interface Wake {
  /** By the time of day. */
  at: number;
  /** When it was so far away as it was when it was set, by the clock that nobody can set. */
  by: number;
  fn: () => void;
}

/**
 * Every moment the engine waits for, on one timer of the platform: that of the earliest. Nothing waits longer than it was
 * to wait when it was set: when the time of day is put back meanwhile, `fn` runs before its time and looks again.
 */
export class Wakes {
  readonly #clock: Clock;
  readonly #log: Pick<Logger, 'error'>;
  readonly #due = new Map<string, Wake>();
  #timer: { by: number; cancel(): void } | null = null;
  #closed = false;

  constructor(clock: Clock, log: Pick<Logger, 'error'>) {
    this.#clock = clock;
    this.#log = log;
  }

  /** Calls `fn` at that time, once, or before it when the clock was put back. A second call with the same key replaces the first; null takes it away. */
  set(key: string, at: number | null, fn: () => void): void {
    if (this.#closed) return;
    if (at === null) this.#due.delete(key);
    else this.#due.set(key, { at, by: this.#by(at), fn });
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

  #by(at: number): number {
    return this.#clock.elapsed() + Math.max(0, at - this.#clock.now());
  }

  #arm(): void {
    const next = Math.min(...[...this.#due.values()].map((d) => d.by));
    if (this.#timer?.by === next) return;
    this.#timer?.cancel();
    this.#timer = null;
    if (next === Infinity) return;
    const timer = this.#clock.setTimer(Math.max(0, next - this.#clock.elapsed()), () => this.#fire());
    this.#timer = { by: next, cancel: () => timer.cancel() };
  }

  #fire(): void {
    this.#timer = null;
    const [now, elapsed] = [this.#clock.now(), this.#clock.elapsed()];
    // Those of a clock that was put forward are nearer now.
    for (const d of this.#due.values()) d.by = Math.min(d.by, this.#by(d.at));
    const due = [...this.#due]
      .filter(([, d]) => d.at <= now || d.by <= elapsed)
      .sort(([, a], [, b]) => a.at - b.at);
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
