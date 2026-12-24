export const PARALLEL_READS = 4;

/**
 * The order of the calls of one turn (rule 19). A call enters when the one before it has begun, if that was a read, or
 * has ended. Up to four reads run side by side; whatever else runs waits until it is alone.
 */
export class Lane {
  #last: Promise<void> = Promise.resolve();
  readonly #reads = new Set<Promise<unknown>>();
  /** A call waits, for the owner or for a child: the ones after it do not start. */
  waiting = false;

  /** Resolves when it is this call's turn. The answer lets the next one in. */
  async enter(): Promise<() => void> {
    const before = this.#last;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#last = promise;
    await before;
    return resolve;
  }

  /** Until there is room for one more read. */
  async room(): Promise<void> {
    while (this.#reads.size >= PARALLEL_READS) await Promise.race(this.#reads);
  }
  /** Until no read is under way. */
  async quiet(): Promise<void> {
    while (this.#reads.size > 0) await Promise.race(this.#reads);
  }

  read<T>(work: Promise<T>): Promise<T> {
    const ended = work.then(
      () => undefined,
      () => undefined,
    );
    this.#reads.add(ended);
    void ended.then(() => this.#reads.delete(ended));
    return work;
  }
}
