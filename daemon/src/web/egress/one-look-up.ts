import { XinuError } from '../../errors.ts';

interface Waiting {
  begin(): void;
  leave(e: XinuError): void;
}

/**
 * One look-up of a name at a time, for a client whose names somebody else may choose. The system looks two names up at
 * once for the whole daemon, and one that never answers keeps its place long after we have stopped waiting for it. So what
 * counts here is the end of the look-up itself. Only as many wait as the proxy lets connections be open.
 */
export class OneLookUp {
  readonly #waiting = new Set<Waiting>();
  #isBusy = false;

  /** `ask` is not called at all when `signal` ends or everything is dropped before its turn. */
  run(signal: AbortSignal, ask: () => Promise<string[]>): Promise<string[]> {
    const { promise, resolve, reject } = Promise.withResolvers<string[]>();
    const over = (): void => one.leave(new XinuError('timeout', 'the name was not looked up in time'));
    const gone = (): void => {
      signal.removeEventListener('abort', over);
      this.#waiting.delete(one);
    };
    const one: Waiting = {
      begin: () => {
        gone();
        this.#isBusy = true;
        void ask()
          .then(resolve, reject)
          .finally(() => {
            this.#isBusy = false;
            this.#next();
          });
      },
      leave: (e) => {
        gone();
        reject(e);
      },
    };
    if (signal.aborted) over();
    else {
      signal.addEventListener('abort', over, { once: true });
      this.#waiting.add(one);
      this.#next();
    }
    return promise;
  }

  /** At a pause: whoever waits gets this. */
  drop(e: XinuError): void {
    for (const one of [...this.#waiting]) one.leave(e);
  }

  #next(): void {
    if (this.#isBusy) return;
    const [first] = this.#waiting;
    first?.begin();
  }
}
