import { getDomain } from 'tldts';
import type { Clock } from '../ports.ts';

declare module '../host.ts' {
  interface PortMap {
    /** Hears the time that a provider puts on an answer that we have asked for anyway. No request is made for it. */
    timeSaid: Pick<TimeSaid, 'heard'>;
  }
}

/** An answer that took longer says too little of the moment at which it was dated. */
const MOST_WAIT_MS = 10_000;
/** The header has whole seconds. */
const SECOND = 1000;
/** Two that are each asked once a day are both there. */
const KEPT_MS = 48 * 60 * 60_000;
/** Two that lie further apart than this contradict each other, and nobody knows who is right. */
const AGREE_MS = 30_000;
/** The clock of this Mac was set when the time of day has moved this much against the time that went by. */
const SET_MS = 5000;

/** Two names of one company are one clock. */
const ALSO: Readonly<Record<string, string>> = { 'githubusercontent.com': 'github.com' };
function companyOf(who: string): string {
  const own = getDomain(who) ?? who;
  return ALSO[own] ?? own;
}

/** Why nobody can say yet how the clock is: nothing was heard, one alone gives another time, or they contradict each other. */
export type ClockWaits = 'first' | 'second' | 'agreement';

interface Heard {
  offMs: number;
  at: number;
  /** The time of day less the time that went by. */
  base: number;
}

/**
 * How far the clock of this Mac is from what others say (L85b, rule 8). That it is wrong needs two of them that agree. That
 * it is right needs one, for then it agrees with the Mac itself, as long as no other contradicts it (R-665).
 */
export class TimeSaid {
  readonly #clock: Clock;
  readonly #heard = new Map<string, Heard>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  #base(): number {
    return this.#clock.now() - this.#clock.elapsed();
  }

  /** `who`: the host that answered over TLS. `askedAt`: when the request left. */
  heard(who: string, date: string | null, askedAt: number): void {
    const now = this.#clock.now();
    const said = Date.parse(date ?? '');
    if (!Number.isFinite(said) || now < askedAt || now - askedAt > MOST_WAIT_MS) return;
    // It was dated somewhere between the two, so the clock is off by something from the first to the second of these.
    const [least, most] = [askedAt - (said + SECOND), now - said];
    // The smallest that fits: nobody is told of a fault that may be none.
    const offMs = least > 0 ? least : most < 0 ? most : 0;
    this.#heard.set(companyOf(who), { offMs, at: now, base: this.#base() });
  }

  offMs(): number | null {
    const [first, ...others] = this.#all();
    if (first === undefined) return null;
    if (Math.abs(first) <= AGREE_MS && others.every((off) => Math.abs(off) <= AGREE_MS)) return first;
    return others.some((off) => Math.abs(off - first) <= AGREE_MS) ? first : null;
  }
  /** What is missing for an answer, or null when there is one. */
  waitsFor(): ClockWaits | null {
    if (this.offMs() !== null) return null;
    return (['first', 'second'] as const)[this.#all().length] ?? 'agreement';
  }

  /** What still counts, the smallest first. */
  #all(): number[] {
    const [now, base] = [this.#clock.now(), this.#base()];
    return [...this.#heard.values()]
      .filter((h) => Math.abs(now - h.at) <= KEPT_MS && Math.abs(base - h.base) <= SET_MS)
      .map((h) => h.offMs)
      .sort((a, b) => Math.abs(a) - Math.abs(b));
  }
}
