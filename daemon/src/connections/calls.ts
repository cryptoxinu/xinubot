import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Credentials } from './types.ts';

/** What ran for an account was ended by a pause, a removal or a stop of the daemon. It says nothing of the service. */
export class Ended extends XinuError {
  constructor() {
    super('paused', 'what used this account was ended');
  }
}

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
  readonly #leaving: (() => Promise<unknown>)[] = [];
  #isOver = false;

  constructor(log: () => Logger) {
    this.#log = log;
  }

  /** `ids`: the account and its suite. After `end` it refuses, and `fn` is never called. */
  run<T>(ids: readonly string[], fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.#isOver) return Promise.reject(new Ended());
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

  /**
   * At a stop of the daemon: ends everything of every account, and nothing begins any more. Else a read whose line is cut
   * by the stop would ask again on a new one. Nobody waits for the end here: what hangs must not hold up the stop.
   */
  end(): void {
    this.#isOver = true;
    for (const calls of this.#running.values()) for (const c of calls) c.end.abort();
  }

  /** `over`: the end of somebody who still needs accounts to stop in good order, as one who hangs up a telephone. */
  waitsFor(over: () => Promise<unknown>): void {
    this.#leaving.push(over);
  }
  /** At a stop of the daemon: `end`, once all that it waits for are done, and after `ms` in any case. */
  async leave(clock: Clock, ms: number): Promise<void> {
    if (this.#leaving.length === 0) {
      this.end();
      return;
    }
    const all = Promise.allSettled(this.#leaving.map((over) => over()));
    await withDeadline(
      clock,
      ms,
      all,
      () => new XinuError('timeout', 'somebody still uses an account'),
    ).catch((e: unknown) => this.#log().error('connections.leave', e, {}));
    this.end();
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

/**
 * Credentials for one call. Once its signal has ended they give nothing any more. `check` throws when they are not those
 * of the account that the call is for; it comes after they were read and before anybody gets them.
 */
export const during = (signal: AbortSignal, c: Credentials, check: () => void = () => {}): Credentials => ({
  ...{ ...c, signal },
  async token() {
    const token = await unlessEnded(signal, c.token());
    check();
    return token;
  },
  entry(name) {
    if (signal.aborted) throw new Ended();
    check();
    return c.entry(name);
  },
});
/** The credentials for one call, as `during` has them. They are not read for a call that was ended, nor waited for. */
export async function credentialsFor(
  signal: AbortSignal,
  read: () => Promise<Credentials>,
  check?: () => void,
): Promise<Credentials> {
  if (signal.aborted) throw new Ended();
  return during(signal, await unlessEnded(signal, read()), check);
}

/** A renewal goes on after a pause and keeps what it got, but nobody who was ended waits for it. */
function unlessEnded<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const end = (): void => reject(new Ended());
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', end));
    if (signal.aborted) end();
    else signal.addEventListener('abort', end);
  });
}
