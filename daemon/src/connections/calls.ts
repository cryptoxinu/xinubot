import type { Logger } from '../log.ts';

interface Call {
  end: AbortController;
  over: Promise<unknown>;
}

/**
 * What runs for an account now. A pause and a removal end all of it and wait for that end, so that nothing goes out
 * after the owner has read "Paused" (rule 25).
 */
export class Calls {
  readonly #running = new Map<string, Set<Call>>();
  readonly #stops = new Map<string, Promise<void>>();
  readonly #log: () => Logger;

  constructor(log: () => Logger) {
    this.#log = log;
  }

  /** `ids`: the account and its suite. */
  run<T>(ids: readonly string[], fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const end = new AbortController();
    const all = signal === undefined ? end.signal : AbortSignal.any([end.signal, signal]);
    const work = Promise.try(() => fn(all));
    const call: Call = { end, over: work.catch(() => undefined) };
    for (const id of ids) this.#running.set(id, (this.#running.get(id) ?? new Set()).add(call));
    const done = (): void => {
      for (const id of ids) {
        const of = this.#running.get(id);
        of?.delete(call);
        if (of?.size === 0) this.#running.delete(id);
      }
    };
    void call.over.then(done);
    return work;
  }

  /** Ends everything of this account, then does `more`. Whoever asks meanwhile waits for the same end. */
  stop(id: string, more: () => Promise<void>): Promise<void> {
    const known = this.#stops.get(id);
    if (known !== undefined) return known;
    const calls = [...(this.#running.get(id) ?? [])];
    for (const c of calls) c.end.abort();
    const run = (async () => {
      await more().catch((e: unknown) => this.#log().error('connections.stop', e, { account: id }));
      await Promise.all(calls.map((c) => c.over));
    })().finally(() => this.#stops.delete(id));
    this.#stops.set(id, run);
    return run;
  }
  /** Undefined: nothing of it runs any more, as after a restart. */
  stopping(id: string): Promise<void> | undefined {
    return this.#stops.get(id);
  }
}
