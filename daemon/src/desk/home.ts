import type { Clock } from '../ports.ts';

const HOUR = 60 * 60_000;
/** The home may get another address, and nobody uses the guest meanwhile. */
export const LOOKED_EVERY_MS = 6 * HOUR;
/** So long a guest may start and wake while nobody can say which address it is. */
export const UNKNOWN_MOST_MS = 24 * HOUR;

export interface HomeParts {
  clock: Clock;
  /** The proxy says whether it knows the address, and looks for it when what it knows is old. */
  ask(): Promise<boolean>;
  kept: HomeKept;
}
/** What outlives the daemon. */
export interface HomeKept {
  /** Since when nobody can say it, in milliseconds. Null: it is known. */
  unknownSince: number | null;
}

/**
 * By which address the internet sees this home (R-604). The proxy refuses it to the guest like the home net. While nobody
 * can say it, a page in the guest could reach what the owner's router opens to everybody, so that lasts a day at most.
 */
export class HomeSeen {
  readonly #p: HomeParts;
  #timer: { cancel(): void } | null = null;
  #generation = 0;
  #isClosed = false;

  constructor(p: HomeParts) {
    this.#p = p;
  }

  /** From now on it is asked for every six hours. */
  async begin(): Promise<void> {
    if (this.#isClosed || this.#timer !== null) return;
    const generation = this.#generation;
    this.#timer = this.#p.clock.setTimer(LOOKED_EVERY_MS, () => {
      if (generation !== this.#generation) return;
      this.#timer = null;
      void this.begin();
    });
    await this.#look();
  }

  /** A later guest may start discovery again. Keep the original deadline for an unknown address. */
  stop(): void {
    this.#generation++;
    this.#timer?.cancel();
    this.#timer = null;
  }

  close(): void {
    this.#isClosed = true;
    this.stop();
  }

  get isUnknown(): boolean {
    return this.#p.kept.unknownSince !== null;
  }

  /** Before each start and each wake. */
  async mayGoOut(): Promise<boolean> {
    if (this.#isClosed) return false;
    const generation = this.#generation;
    await this.#look();
    if (generation !== this.#generation) return false;
    const since = this.#p.kept.unknownSince;
    return since === null || this.#p.clock.now() - since < UNKNOWN_MOST_MS;
  }

  async #look(): Promise<void> {
    const generation = this.#generation;
    const { kept, clock } = this.#p;
    const isKnown = await this.#p.ask().catch(() => false);
    if (generation !== this.#generation) return;
    const now = clock.now();
    if (isKnown) kept.unknownSince = null;
    // A clock that was set back would make the day longer.
    else if (kept.unknownSince === null || kept.unknownSince > now) kept.unknownSince = now;
  }
}
