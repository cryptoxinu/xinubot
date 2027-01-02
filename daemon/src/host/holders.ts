import type { ChildProcess } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';

/** Every program that Node starts for us is said here, whoever starts it. */
const CHANNEL = 'child_process';

/**
 * Since when somebody lives that may hold a file: a run, or a program that this process has started. Whatever was touched
 * since then may be theirs, however long ago that is.
 */
export class Living {
  readonly #clock: Clock;
  readonly #programs = new Map<ChildProcess, number>();
  readonly #hear = (message: unknown): void => {
    const child = (message as { process: ChildProcess }).process;
    const since = this.#clock.now();
    child.once('spawn', () => this.#programs.set(child, since));
    child.once('exit', () => this.#programs.delete(child));
  };

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  begin(): void {
    subscribe(CHANNEL, this.#hear);
  }
  stop(): void {
    unsubscribe(CHANNEL, this.#hear);
    this.#programs.clear();
  }

  /** Infinity: nobody. */
  since(r: Reader): number {
    const run = r
      .prepare("SELECT min(created_at) AS at FROM runs WHERE state IN ('running', 'needs_owner')")
      .get()?.['at'];
    return Math.min(...this.#programs.values(), typeof run === 'number' ? run : Infinity);
  }
}
