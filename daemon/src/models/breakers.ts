import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { Profile } from './profiles.ts';

const FIRST_MS = 60_000;
const LONGEST_MS = 15 * 60_000;
export const QUOTA_MS = 15 * 60_000;
/** A provider can name the first day of the next month. Nothing it says holds us for longer. */
const MOST_MS = 32 * 24 * 60 * 60_000;

export type BreakerState = 'cooling' | 'quota' | 'sign_in_lost';
export interface Breaker {
  state: BreakerState;
  until: number;
}

/** An outage belongs to the address, so that two servers under one slug do not cool each other. */
export const vendorKey = (p: Profile): string => `${p.provider}@${new URL(p.baseUrl).host}`;
export const profileKey = (p: Pick<Profile, 'provider' | 'profile'>): string => `${p.provider}/${p.profile}`;

/** The rows of `breakers` that this module owns. They outlive a restart. */
export class Breakers {
  readonly #store: () => Store;
  readonly #clock: Clock;
  /** Counts what was heard against each key, as two answers can come within one millisecond. */
  readonly #heard = new Map<string, number>();

  constructor(store: () => Store, clock: Clock) {
    this.#store = store;
    this.#clock = clock;
  }

  #row(key: string): (Breaker & { opened: number }) | null {
    const r = this.#store().readTx((q) =>
      q.prepare('SELECT state, until, created_at FROM breakers WHERE provider = ?').get([key]),
    );
    if (r === undefined) return null;
    return {
      state: String(r['state']) as BreakerState,
      until: Number(r['until']),
      opened: Number(r['created_at']),
    };
  }

  /** The breaker that holds this key back now. A lost sign-in is shown and holds nothing back. */
  open(key: string): Breaker | null {
    const r = this.#row(key);
    return r !== null && r.state !== 'sign_in_lost' && r.until > this.#clock.now() ? r : null;
  }

  signInLost(p: Profile): boolean {
    return this.#row(profileKey(p))?.state === 'sign_in_lost';
  }

  /** What holds a profile back now: its own breaker or that of its vendor, whichever ends later. */
  hold(p: Profile): Breaker | null {
    const open = [this.open(profileKey(p)), this.open(vendorKey(p))].filter((b) => b !== null);
    return open.sort((a, b) => b.until - a.until)[0] ?? null;
  }

  heard(p: Profile): ReadonlyMap<string, number> {
    return new Map([profileKey(p), vendorKey(p)].map((k) => [k, this.#heard.get(k) ?? 0]));
  }

  /** Opens it until the time the provider named, or for a minute, doubled at each failure in a row up to 15. */
  trip(key: string, state: BreakerState, reason: string, stated?: number): void {
    this.#heard.set(key, (this.#heard.get(key) ?? 0) + 1);
    const now = this.#clock.now();
    const before = this.#row(key);
    let wait = state === 'quota' ? QUOTA_MS : FIRST_MS;
    if (state === 'cooling' && before?.state === 'cooling')
      wait = Math.min(LONGEST_MS, Math.max(FIRST_MS, 2 * (before.until - before.opened)));
    let until = stated === undefined ? now + wait : Math.min(stated, now + MOST_MS);
    if (state === 'sign_in_lost') until = now;
    // A short pause does not end a longer one of an empty account.
    else if (before !== null && before.state === 'quota' && before.until > until) return;
    this.#store().tx((t) =>
      t
        .prepare(
          `INSERT INTO breakers (provider, state, until, reason, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (provider) DO UPDATE SET state = excluded.state, until = excluded.until,
             reason = excluded.reason, created_at = excluded.created_at`,
        )
        .run([key, state, until, reason, now]),
    );
  }

  /** A good answer closes what was open when its request began, and nothing that was heard since. Gives what stands. */
  clear(then: ReadonlyMap<string, number>): { newer: string[] } {
    const newer = [...then].filter(([k, n]) => (this.#heard.get(k) ?? 0) !== n).map(([k]) => k);
    const open = [...then.keys()].filter((k) => !newer.includes(k) && this.#row(k) !== null);
    if (open.length > 0) this.#drop(open);
    return { newer };
  }

  #drop(open: string[]): void {
    this.#store().tx((t) => {
      const drop = t.prepare('DELETE FROM breakers WHERE provider = ?');
      for (const k of open) drop.run([k]);
    });
  }
}
