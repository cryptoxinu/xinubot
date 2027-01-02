/** Holds back what is too much at once: in all, for one run and for one host (rule 17). */
export class Gate {
  readonly #most: Readonly<Record<string, number>>;
  readonly #at = new Map<string, number>();
  readonly #queue: { keys: string[]; go: () => void }[] = [];

  /** `most`: by the kind of a key, which is the part before its first colon. */
  constructor(most: Readonly<Record<string, number>>) {
    this.#most = most;
  }

  async in<T>(keys: string[], signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    await this.#enter(keys, signal);
    try {
      return await work();
    } finally {
      for (const k of keys) {
        const n = (this.#at.get(k) ?? 1) - 1;
        if (n === 0) this.#at.delete(k);
        else this.#at.set(k, n);
      }
      this.#next();
    }
  }

  #enter(keys: string[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const one = { keys, go: resolve };
    const left = (): void => {
      const i = this.#queue.indexOf(one);
      if (i < 0) return;
      this.#queue.splice(i, 1);
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', left, { once: true });
    this.#queue.push(one);
    this.#next();
    return promise.finally(() => signal.removeEventListener('abort', left));
  }
  /** The first that fits, so that one slow host does not hold back the rest. */
  #next(): void {
    for (let i = 0; i < this.#queue.length; i++) {
      const one = this.#queue[i];
      if (one?.keys.every((k) => (this.#at.get(k) ?? 0) < (this.#most[k.split(':')[0] ?? ''] ?? 1)) !== true)
        continue;
      for (const k of one.keys) this.#at.set(k, (this.#at.get(k) ?? 0) + 1);
      this.#queue.splice(i--, 1);
      one.go();
    }
  }
}
