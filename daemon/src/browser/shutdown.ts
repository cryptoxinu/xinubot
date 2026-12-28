import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';

/** Shared from the start so that the daemon's deadline also reaches a close already in progress. */
export class BrowserShutdown {
  readonly #clock: Clock;
  readonly #grace = new AbortController();
  readonly #end = new AbortController();
  #until = Infinity;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  get grace(): AbortSignal {
    return this.#grace.signal;
  }
  get signal(): AbortSignal {
    return this.#end.signal;
  }
  get left(): number {
    return this.signal.aborted ? 0 : Math.max(0, this.#until - this.#clock.elapsed());
  }

  /** A quarter for the library, the last eighth for tabs. Measure the time left on the monotonic clock. */
  begin(deadline: number): () => void {
    const ms = Math.max(0, deadline - this.#clock.now());
    const processes = ms - ms / 8;
    this.#until = this.#clock.elapsed() + processes;
    const grace = this.#clock.setTimer(ms / 4, () => this.#grace.abort());
    const end = this.#clock.setTimer(processes, () => this.#end.abort());
    return () => {
      grace.cancel();
      end.cancel();
      this.#grace.abort();
      this.#end.abort();
    };
  }

  /** A silent process check is a failure. In particular it is never proof of an empty folder. */
  wait<T>(work: Promise<T>): Promise<T> {
    const { signal } = this;
    return new Promise((resolve, reject) => {
      const stop = (): void => reject(new XinuError('timeout', 'the browser did not finish closing'));
      if (this.left === 0) stop();
      else signal.addEventListener('abort', stop, { once: true });
      work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });
  }
}
