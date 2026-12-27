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
const KEPT_MS = 24 * 60 * 60_000;
/** Two that lie further apart than this contradict each other, and nobody knows who is right. */
const AGREE_MS = 30_000;
/** The clock of this Mac was set when the time of day has moved this much against the time that went by. */
const SET_MS = 5000;

interface Heard {
  offMs: number;
  at: number;
  /** The time of day less the time that went by. */
  base: number;
}

/** How far the clock of this Mac is from what two providers say, or null while no two of them agree (L85b, rule 8). */
export class TimeSaid {
  readonly #clock: Clock;
  readonly #heard = new Map<string, Heard>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  #base(): number {
    return this.#clock.now() - this.#clock.elapsed();
  }

  /** `who`: the company that answered over TLS. `askedAt`: when the request left. */
  heard(who: string, date: string | null, askedAt: number): void {
    const now = this.#clock.now();
    const said = Date.parse(date ?? '');
    if (!Number.isFinite(said) || now < askedAt || now - askedAt > MOST_WAIT_MS) return;
    // It was dated somewhere between the two, so the clock is off by something from the first to the second of these.
    const [least, most] = [askedAt - (said + SECOND), now - said];
    // The smallest that fits: nobody is told of a fault that may be none.
    const offMs = least > 0 ? least : most < 0 ? most : 0;
    this.#heard.set(who, { offMs, at: now, base: this.#base() });
  }

  offMs(): number | null {
    const [now, base] = [this.#clock.now(), this.#base()];
    const all = [...this.#heard.values()]
      .filter((h) => Math.abs(now - h.at) <= KEPT_MS && Math.abs(base - h.base) <= SET_MS)
      .map((h) => h.offMs)
      .sort((a, b) => Math.abs(a) - Math.abs(b));
    const [first, ...others] = all;
    if (first === undefined) return null;
    return others.some((off) => Math.abs(off - first) <= AGREE_MS) ? first : null;
  }
}
