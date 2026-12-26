import { systemClock } from '../../../daemon/src/clock.ts';
import type { Clock } from '../../../daemon/src/ports.ts';

/**
 * Time as it is, and so much ahead of it as a test has moved it. A move is a host that wakes from sleep: what fell due
 * meanwhile runs at once, the earliest first.
 */
export class MovableClock implements Clock {
  #ahead: number;
  readonly #timers = new Set<{ at: number; fn: () => void; real: { cancel(): void } }>();

  constructor(ahead = 0) {
    this.#ahead = ahead;
  }

  get ahead(): number {
    return this.#ahead;
  }
  now(): number {
    return systemClock.now() + this.#ahead;
  }
  elapsed(): number {
    return systemClock.elapsed() + this.#ahead;
  }

  setTimer(ms: number, fn: () => void): { cancel(): void } {
    const run = (): void => {
      this.#timers.delete(timer);
      fn();
    };
    const timer = { at: this.elapsed() + Math.max(0, ms), fn: run, real: systemClock.setTimer(ms, run) };
    this.#timers.add(timer);
    return {
      cancel: () => {
        this.#timers.delete(timer);
        timer.real.cancel();
      },
    };
  }

  move(ms: number): void {
    this.#ahead += ms;
    const now = this.elapsed();
    for (const t of [...this.#timers].sort((a, b) => a.at - b.at)) {
      t.real.cancel();
      t.real = systemClock.setTimer(t.at - now, t.fn);
    }
  }
}
