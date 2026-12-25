import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';

/** Every moment the engine waits for, on one timer of the platform: that of the earliest. */
export class Wakes {
  readonly #clock: Clock;
  readonly #log: Pick<Logger, 'error'>;
  readonly #due = new Map<string, { at: number; fn: () => void }>();
  /** By the time that passes, not by the time of day. */
  readonly #beats: { at: number; ms: number; fn: () => void }[] = [];
  #timer: { at: number; beat: number; cancel(): void } | null = null;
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

  /** Calls `fn` again and again after so much time, whatever the time of day is set to meanwhile. */
  every(ms: number, fn: () => void): void {
    if (this.#closed) return;
    this.#beats.push({ at: this.#clock.elapsed() + ms, ms, fn });
    this.#arm();
  }

  close(): void {
    this.#closed = true;
    this.#beats.length = 0;
    this.#due.clear();
    this.#arm();
  }

  #arm(): void {
    const at = Math.min(...[...this.#due.values()].map((d) => d.at));
    const beat = Math.min(...this.#beats.map((b) => b.at));
    if (this.#timer?.at === at && this.#timer.beat === beat) return;
    this.#timer?.cancel();
    this.#timer = null;
    const wait = Math.min(at - this.#clock.now(), beat - this.#clock.elapsed());
    if (wait === Infinity) return;
    const timer = this.#clock.setTimer(Math.max(0, wait), () => this.#fire());
    this.#timer = { at, beat, cancel: () => timer.cancel() };
  }

  #fire(): void {
    this.#timer = null;
    const [now, elapsed] = [this.#clock.now(), this.#clock.elapsed()];
    const due = [...this.#due].filter(([, d]) => d.at <= now).sort(([, a], [, b]) => a.at - b.at);
    for (const [key] of due) this.#due.delete(key);
    const beats = this.#beats.filter((b) => b.at <= elapsed);
    for (const b of beats) b.at = elapsed + b.ms;
    // The others are due as well when one fails.
    for (const [key, d] of due) this.#call(key, d.fn);
    for (const b of beats) this.#call('beat', b.fn);
    this.#arm();
  }

  #call(wake: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.#log.error('engine.wake', error, { wake });
    }
  }
}
