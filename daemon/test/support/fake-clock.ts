import type { Clock } from '../../src/ports.ts';
import { quiet } from './outside.ts';

/** A clock that stands still until a test moves it. */
export class FakeClock implements Clock {
  #elapsed = 0;
  /** What the time of day is ahead of that. */
  #offset: number;
  #timers: { at: number; fn: () => void }[] = [];
  /** So many milliseconds pass whenever somebody looks at the time of day. */
  passes = 0;

  constructor(now = 1_800_000_000_000) {
    this.#offset = now;
  }

  now(): number {
    this.#offset += this.passes;
    return this.#offset + this.#elapsed;
  }

  elapsed(): number {
    return this.#elapsed;
  }

  /** Sets the time of day, as an owner or a time server does. No time passes. */
  set(by: number): void {
    this.#offset += by;
  }

  setTimer(ms: number, fn: () => void): { cancel(): void } {
    const timer = { at: this.#elapsed + Math.max(0, ms), fn };
    this.#timers.push(timer);
    return { cancel: () => void (this.#timers = this.#timers.filter((t) => t !== timer)) };
  }

  /**
   * Moves time and runs what falls due, in order. Lets promises settle before, between and after, and what they read from
   * the disk: no time passes while the disk works, so a slow one brings no test into a time limit.
   */
  async advance(ms: number): Promise<void> {
    const end = this.#elapsed + ms;
    await settle();
    for (;;) {
      const next = this.#timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.#timers = this.#timers.filter((t) => t !== next);
      this.#elapsed = Math.max(this.#elapsed, next.at);
      next.fn();
      await settle();
    }
    this.#elapsed = end;
  }

  /** Moves time at once, as when a host wakes from sleep: what fell due meanwhile runs once, late. */
  async jump(ms: number): Promise<void> {
    this.#elapsed += ms;
    await this.advance(0);
  }

  /** Drops every timer, as the end of a process does. */
  forget(): void {
    this.#timers = [];
  }

  /** In how many milliseconds each timer falls due. */
  get due(): number[] {
    return this.#timers.map((t) => t.at - this.#elapsed);
  }
  get waiting(): number {
    return this.#timers.length;
  }
}

/** Lets everything run that waits for nothing but its turn or a file. */
export const settle = (): Promise<void> => quiet(3);
