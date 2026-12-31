import type { ChildProcess } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';

/** Node tells of every child of this program here, also of one that a library begins. */
const BIRTHS = 'child_process';

/**
 * The process group of one Chrome that the library begins, held from its birth. The library starts it as the first of a
 * group of its own, and all its helpers stay in there. It is our own child, so its number cannot mean anybody else before
 * its end was seen here, and the number of a group is not given anew while somebody is in it. So one signal ends all of
 * them, and no page, no library and no list of processes has to answer for that.
 */
export class ChromeGroup {
  readonly #marker: string;
  #first: ChildProcess | null = null;
  #isEnded = false;
  #isEmpty = false;

  /** Made before the library is called. `marker`: the argument that names this one launch. */
  constructor(marker: string) {
    this.#marker = marker;
    subscribe(BIRTHS, this.#onBirth);
  }
  readonly #onBirth = (message: unknown): void => {
    const { process: child } = message as { process: ChildProcess };
    // Its arguments are known once it runs.
    child.once('spawn', () => {
      if (this.#first !== null || !child.spawnargs.includes(this.#marker)) return;
      this.#first = child;
      this.forget();
      child.once('exit', () => this.#reaches(0));
      if (this.#isEnded) this.end();
    });
  };

  /** Named by its first process. */
  get id(): number | null {
    return this.#first?.pid ?? null;
  }

  /** No other Chrome is born to this launch. */
  forget(): void {
    unsubscribe(BIRTHS, this.#onBirth);
  }

  /** Ends all of it at once, and one that is not born yet as soon as it is. */
  end(): void {
    this.#isEnded = true;
    this.#reaches('SIGKILL');
  }

  /** It was told to end, and nobody is in it. */
  get isOver(): boolean {
    return this.#isEnded && !this.#reaches(0);
  }

  #reaches(signal: 'SIGKILL' | 0): boolean {
    const pid = this.#first?.pid;
    if (pid === undefined || this.#isEmpty) return false;
    try {
      process.kill(-pid, signal);
    } catch (e) {
      // Any other answer is no proof: the Mac says EPERM of a group whose last one has ended and was not collected yet.
      this.#isEmpty = (e as NodeJS.ErrnoException).code === 'ESRCH';
    }
    return !this.#isEmpty;
  }
}
