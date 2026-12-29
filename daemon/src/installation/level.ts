import type { MemoryLevel } from '../engine/types.ts';
import type { Helper } from '../helper/client.ts';
import type { Clock } from '../ports.ts';
import type { HostLevel } from './index.ts';

const RANK: Readonly<Record<HostLevel, number>> = { green: 0, amber: 1, red: 2 };
export const isWorse = (now: HostLevel, before: HostLevel): boolean => RANK[now] > RANK[before];
/** What each level means for the large parts: `amber` ends what nobody waits for, and `red` the browser too. */
export const FOR_PARTS: Readonly<Record<HostLevel, MemoryLevel>> = {
  ...{ green: 'calm', amber: 'tight', red: 'short' },
};
/** The one sentence of R-246. */
export const BUSY = 'The computer is busy. I can answer, but browsing and longer jobs wait.';

/** One that cannot be read counts as the worst. */
export async function readLevel(helper: Helper): Promise<HostLevel> {
  try {
    return (await helper.call('system.level', {})).level;
  } catch {
    // Not a fault to report: Xinu Host says itself when it is away, and the level says what follows here.
    return 'red';
  }
}

/** So long one holds the lock of the host, and then another has its turn. */
const SLICE_MS = 2 * 60_000;
/** So long one waits for it. */
const PATIENCE_MS = 10 * 60_000;
const AGAIN_MS = 5000;
/** Between two slices, so that whoever waits gets the lock. */
const PAUSE_MS = AGAIN_MS + 1000;
/** The operator's own waits for one slice. Whoever holds it longer has a fault, and that holds up nothing here. */
const OWN_PATIENCE_MS = SLICE_MS + 2 * AGAIN_MS;

/**
 * The one lock of a host for work that keeps it busy (R-246, point 6), held in slices. Work that is under way is not cut in
 * two: at the end of a slice another installation may begin beside it.
 */
export class HeavyTurns {
  readonly #helper: () => Helper;
  readonly #clock: Clock;
  readonly #level: () => HostLevel;
  readonly #isOwn: () => boolean;
  /** Whoever has the lock kept it for longer than a slice. Nobody waits for that one again. */
  #isStuck = false;
  /** How many here work under the one hold. */
  #users = 0;
  #slice: { cancel(): void } | null = null;
  #work: Promise<unknown> = Promise.resolve();

  constructor(o: { helper: () => Helper; clock: Clock; level: () => HostLevel; isOwn: () => boolean }) {
    this.#helper = o.helper;
    this.#clock = o.clock;
    this.#level = o.level;
    this.#isOwn = o.isOwn;
  }

  /** Null: put it off. */
  async take(): Promise<(() => void) | null> {
    this.#users += 1;
    let hasEnded = false;
    const end = (): void => {
      if (hasEnded) return;
      hasEnded = true;
      this.#users -= 1;
      if (this.#users === 0) this.#letGo();
    };
    const mine = this.#slice !== null ? Promise.resolve(true) : this.#after(() => this.#wait());
    if (await mine) return end;
    end();
    return null;
  }

  /** One question at a time goes to Xinu Host. */
  #after<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#work.then(work);
    this.#work = next.catch(() => undefined);
    return next;
  }

  async #wait(): Promise<boolean> {
    if (this.#slice !== null) return true;
    const isOwn = this.#isOwn();
    const until = this.#clock.elapsed() + (isOwn ? OWN_PATIENCE_MS : PATIENCE_MS);
    for (;;) {
      const state = await this.#ask(true);
      if (state !== 'taken') {
        this.#isStuck = false;
        if (state === 'held') this.#slice = this.#clock.setTimer(SLICE_MS, () => this.#next());
        return true;
      }
      if (isOwn && (this.#isStuck || this.#clock.elapsed() >= until)) {
        this.#isStuck = true;
        return true;
      }
      if (this.#clock.elapsed() >= until) return this.#level() === 'green';
      await new Promise<void>((resolve) => void this.#clock.setTimer(AGAIN_MS, resolve));
    }
  }

  /** `free`: this host has no such lock, or a Xinu Host that knows of none. */
  async #ask(on: boolean): Promise<'held' | 'taken' | 'free'> {
    try {
      return (await this.#helper().call('system.heavy_lock', { on })).state;
    } catch {
      return 'free';
    }
  }

  #next(): void {
    void this.#after(async () => {
      await this.#ask(false);
      if (this.#users === 0) return void (this.#slice = null);
      this.#slice = this.#clock.setTimer(PAUSE_MS, () => {
        this.#slice = null;
        if (this.#users > 0) void this.#after(() => this.#wait());
      });
    });
  }

  #letGo(): void {
    this.#slice?.cancel();
    this.#slice = null;
    void this.#after(async () => {
      if (this.#users === 0) await this.#ask(false);
    });
  }
}
