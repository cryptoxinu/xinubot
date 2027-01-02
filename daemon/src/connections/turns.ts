import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';

const MINUTE = 60_000;
/** So many requests of one account go out in a minute, whichever of its parts asks (rule 56). */
export const PER_MINUTE = 60;
/** Nobody waits longer than this for a service that wants to be left alone. */
const MOST_WAIT = MINUTE;
/** A shorter wait is over before anybody has read of it. */
const LEAST_TOLD = 1_000;

export const tooBusy = (): XinuError =>
  new XinuError('timeout', 'the service takes no more requests of this account for now');
const stopped = (): XinuError => new XinuError('paused', 'what used this account was ended');

/** Hears that a request waits, and until when by the clock on the wall. Null: that wait is over. */
export type Tells = (until: number | null) => void;
interface Hearer {
  tells: Tells;
  heard: boolean;
}

/** The queue of the requests of each account, by the id of the row that holds its sign-in. First come, first served. */
export class Turns {
  readonly #clock: Clock;
  /** When the requests of the last minute went out, on the clock that nobody can set. */
  readonly #gone = new Map<string, number[]>();
  readonly #last = new Map<string, Promise<void>>();
  readonly #quietUntil = new Map<string, number>();
  /** Who is in the queue and wants to hear of a wait, and until when the first of the queue waits now. */
  readonly #hearers = new Map<string, Set<Hearer>>();
  readonly #waits = new Map<string, number>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Ends when the next request may go out, which counts from then on. Whoever waits behind another one hears of it too. */
  async next(id: string, signal: AbortSignal, tells?: Tells): Promise<void> {
    if (tells === undefined) return this.#next(id, signal);
    const hearer: Hearer = { tells, heard: false };
    const all = this.#hearers.get(id) ?? new Set();
    this.#hearers.set(id, all.add(hearer));
    const until = this.#waits.get(id);
    if (until !== undefined) tell(hearer, until);
    try {
      await this.#next(id, signal);
    } finally {
      all.delete(hearer);
      if (all.size === 0 && this.#hearers.get(id) === all) this.#hearers.delete(id);
      if (hearer.heard) tells(null);
    }
  }

  #next(id: string, signal: AbortSignal): Promise<void> {
    const before = this.#last.get(id) ?? Promise.resolve();
    const mine = before.then(() => this.#turn(id, signal));
    const settled = mine.catch(() => undefined);
    this.#last.set(id, settled);
    void settled.then(() => {
      if (this.#last.get(id) === settled) this.#last.delete(id);
    });
    // Whoever is stopped does not wait for those before them.
    return Promise.race([mine, ended(signal)]);
  }

  /** The service said that it wants no request for so long. */
  quiet(id: string, ms: number): void {
    const until = this.#clock.elapsed() + ms;
    this.#quietUntil.set(id, Math.max(until, this.#quietUntil.get(id) ?? 0));
  }

  async #turn(id: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      if (signal.aborted) throw stopped();
      const now = this.#clock.elapsed();
      const quiet = (this.#quietUntil.get(id) ?? 0) - now;
      if (quiet > MOST_WAIT) throw tooBusy();
      const gone = (this.#gone.get(id) ?? []).filter((at) => at > now - MINUTE);
      const full = gone.length < PER_MINUTE ? 0 : (gone[0] ?? now) + MINUTE - now;
      const wait = Math.max(quiet, full);
      if (wait <= 0) {
        this.#quietUntil.delete(id);
        this.#gone.set(id, [...gone, now]);
        return;
      }
      const until = this.#clock.now() + wait;
      if (wait >= LEAST_TOLD) {
        this.#waits.set(id, until);
        for (const hearer of this.#hearers.get(id) ?? []) tell(hearer, until);
      }
      await this.#pass(wait, signal);
      this.#waits.delete(id);
    }
  }

  #pass(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        timer.cancel();
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = this.#clock.setTimer(ms, done);
      signal.addEventListener('abort', done);
    });
  }
}

function tell(hearer: Hearer, until: number): void {
  hearer.heard = true;
  hearer.tells(until);
}
function ended(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(stopped());
    else signal.addEventListener('abort', () => reject(stopped()), { once: true });
  });
}
