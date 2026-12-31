import type { RouteId } from '@xinu/proto';

/** The reads that may load a whole page of content. Everything else, a pause and an answer first, never waits here. */
export const HEAVY: ReadonlySet<RouteId> = new Set([
  'GET /snapshot',
  'GET /sync',
  'GET /state',
  'GET /threads/{id}/events',
  'GET /library/files',
  'GET /folders',
  'GET /errands',
  'GET /audit',
]);

/** Lets a few at a time do something, and fewer of one device, so that a stalled one leaves room for the others. */
export class Turns {
  readonly #most: number;
  readonly #each: number;
  readonly #busy = new Map<string, number>();
  #all = 0;
  #waiting: { who: string; go: () => void }[] = [];
  #closed = false;

  constructor(o: { most: number; each: number }) {
    this.#most = o.most;
    this.#each = o.each;
  }

  /** Resolves when it is the caller's turn, with what ends it. Rejects as soon as `gone` says that nobody waits. */
  async take(who: string, gone?: AbortSignal): Promise<() => void> {
    gone?.throwIfAborted();
    if (this.#free(who)) this.#count(who, 1);
    else await this.#wait(who, gone);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#count(who, -1);
      this.#next();
    };
  }

  #wait(who: string, gone?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const leave = (): void => {
        this.#waiting = this.#waiting.filter((w) => w !== mine);
        reject(gone?.reason as Error);
      };
      const go = (): void => {
        gone?.removeEventListener('abort', leave);
        resolve();
      };
      const mine = { who, go };
      this.#waiting.push(mine);
      gone?.addEventListener('abort', leave, { once: true });
    });
  }

  #free(who: string): boolean {
    return this.#closed || (this.#all < this.#most && (this.#busy.get(who) ?? 0) < this.#each);
  }

  #count(who: string, by: number): void {
    this.#all += by;
    const n = (this.#busy.get(who) ?? 0) + by;
    if (n === 0) this.#busy.delete(who);
    else this.#busy.set(who, n);
  }

  /** The first in line whose device has room; it is counted before anybody else can ask. */
  #next(): void {
    for (;;) {
      const i = this.#waiting.findIndex((w) => this.#free(w.who));
      const [first] = i === -1 ? [] : this.#waiting.splice(i, 1);
      if (first === undefined) return;
      this.#count(first.who, 1);
      first.go();
    }
  }

  /** At a stop nobody waits any more. */
  close(): void {
    this.#closed = true;
    this.#next();
  }
}
