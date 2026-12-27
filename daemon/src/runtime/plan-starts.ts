/**
 * Every start of a vendor's program for a plan, whatever it is for, so that signing out can end what still works with
 * the sign-in, and a stop of the daemon can wait for all of it.
 */
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { type PlanLogins, signedOut } from './plan-logins.ts';

interface Asked {
  account: string;
  signal: AbortSignal;
  /** It is to end the sign-in, so it may still use one that is on its way out. */
  isFarewell?: boolean;
}
interface Begun {
  child: { exited: Promise<unknown> };
  end(): Promise<void>;
}
export interface PlanStartsParts<O, S> {
  start: (o: O) => Promise<S>;
  logins: Pick<PlanLogins, 'begins' | 'isLeaving'>;
  log: () => Logger;
  /** How the log names the program. */
  name: string;
}

export class PlanStarts<O extends Asked, S extends Begun> {
  readonly #p: PlanStartsParts<O, S>;
  /** How to end each start of the program that has not ended. */
  readonly #up = new Set<() => Promise<void>>();
  /** What goes on in the background, and every start that is under way. */
  readonly #atWork = new Set<Promise<unknown>>();
  #isOver = false;

  constructor(p: PlanStartsParts<O, S>) {
    this.#p = p;
  }
  get isOver(): boolean {
    return this.#isOver;
  }

  /** The start that everybody uses. */
  readonly start = (o: O): Promise<S> => this.busy(this.#start(o));

  /**
   * Whoever takes the sign-in away ends this start too, also while it is under way: they wait until it is there and gone
   * again, or it would make the folder anew behind them.
   */
  async #start(o: O): Promise<S> {
    if (this.#isOver) throw stopping();
    const { logins, start, log, name } = this.#p;
    const stop = new AbortController();
    const under = Promise.withResolvers<S | null>();
    let ending: Promise<void> | null = null;
    const end = (): Promise<void> => {
      stop.abort();
      // Only a confirmed shutdown releases the login. Share an attempt, but allow a failed one to be retried.
      return (ending ??= under.promise
        .then((s) => s?.end())
        .then(done, (e: unknown) => {
          ending = null;
          throw e;
        }));
    };
    const over = logins.begins(o.account, end, o.isFarewell);
    this.#up.add(end);
    const done = (): void => {
      over();
      this.#up.delete(end);
    };
    let started: S;
    try {
      started = await start({ ...o, signal: AbortSignal.any([o.signal, stop.signal]) });
    } catch (e) {
      under.resolve(null);
      done();
      throw e;
    }
    under.resolve(started);
    // Sign-out marks the account before it waits for a pending login to stop.
    if (stop.signal.aborted || (!o.isFarewell && logins.isLeaving(o.account))) {
      await end();
      throw this.#isOver ? stopping() : signedOut();
    }
    void started.child.exited.then(end, end).catch((e: unknown) => log().error(`${name}.end`, e));
    return { ...started, end };
  }

  /** Has `stop` wait for this too. */
  busy<T>(work: Promise<T>): Promise<T> {
    this.#atWork.add(work);
    const over = (): void => void this.#atWork.delete(work);
    work.then(over, over);
    return work;
  }

  /** Nothing is started after it. `others`: what else has to end before nothing begins anything any more. */
  async stop(others: () => Promise<unknown>): Promise<void> {
    this.#isOver = true;
    await Promise.all([...this.#up].map((end) => end()));
    await others();
    // One can begin another, as a list that is asked for again starts the program.
    while (this.#atWork.size > 0) await Promise.allSettled(this.#atWork);
  }
}

const stopping = (): XinuError => new XinuError('conflict', 'Xinu Bot is stopping');
