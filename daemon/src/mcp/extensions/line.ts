interface Waiting {
  go: () => void;
  isQuiet: boolean;
}

/**
 * Lets one work of its kind go on at a time, and has the others wait in line. What the owner has asked for goes before what
 * Xinu Bot does by itself.
 */
export class Line {
  #isBusy = false;
  readonly #waiting: Waiting[] = [];

  /** `signal` takes one that waits out of the line. `ended`: what it then throws. */
  async run<T>(
    work: () => Promise<T>,
    { signal, isQuiet = false, ended }: { signal: AbortSignal; isQuiet?: boolean; ended: () => Error },
  ): Promise<T> {
    if (signal.aborted) throw ended();
    if (this.#isBusy) await this.#place(signal, isQuiet, ended);
    this.#isBusy = true;
    try {
      return await work();
    } finally {
      // It stays busy for the next one, so nobody comes in between.
      const next = this.#waiting.shift();
      if (next === undefined) this.#isBusy = false;
      else next.go();
    }
  }
  #place(signal: AbortSignal, isQuiet: boolean, ended: () => Error): Promise<void> {
    return new Promise((resolve, reject) => {
      const gone = (): void => {
        this.#waiting.splice(this.#waiting.indexOf(me), 1);
        reject(ended());
      };
      const go = (): void => {
        signal.removeEventListener('abort', gone);
        resolve();
      };
      const me: Waiting = { go, isQuiet };
      signal.addEventListener('abort', gone, { once: true });
      const firstQuiet = isQuiet ? -1 : this.#waiting.findIndex((w) => w.isQuiet);
      this.#waiting.splice(firstQuiet < 0 ? this.#waiting.length : firstQuiet, 0, me);
    });
  }
}
