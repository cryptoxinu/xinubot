import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Profile } from './profiles.ts';

const FIRST_MS = 60_000;
/** The first rest after no connection came about: a hiccup of the network is over by then. */
const UNREACHED_MS = 5_000;
const LONGEST_MS = 15 * 60_000;
export const QUOTA_MS = 15 * 60_000;

export type BreakerState = 'cooling' | 'quota' | 'sign_in_lost';
/** What is held back: the address of the vendor, or one profile for its limit, its empty account or its sign-in. */
export type Cause = 'vendor' | 'limit' | 'quota' | 'sign_in';
export interface Hold {
  cause: Exclude<Cause, 'sign_in'>;
  until: number;
  /** Nobody named the time: it is a rest of our own, and no time of reset. */
  isGuess?: true;
}
/** The reason of a hold by the limit of a plan whose program did not say until when. */
export const NO_TIME = 'the plan limit was reached, and no time was named';
const STATES: Record<Cause, BreakerState> = {
  ...{ vendor: 'cooling', limit: 'cooling', quota: 'quota', sign_in: 'sign_in_lost' },
};

export const profileKey = (p: Pick<Profile, 'provider' | 'profile'>): string => `${p.provider}/${p.profile}`;
/** An outage belongs to the address, so that two servers under one slug do not cool each other. */
const keyOf = (p: Profile, cause: Cause): string => {
  if (cause === 'vendor')
    return `${p.provider}@${p.kind === 'plan_login' ? p.runtime : new URL(p.baseUrl).host}`;
  return cause === 'limit' ? profileKey(p) : `${profileKey(p)}#${cause}`;
};
const HOLDS = ['vendor', 'limit', 'quota'] as const;
const OWN = ['limit', 'quota', 'sign_in'] as const;

/** The rows of `breakers` that this module owns, one for each cause. They outlive a restart. */
export class Breakers {
  readonly #store: () => Store;
  readonly #clock: Clock;
  /** Counts what was heard against each key, as two answers can come within one millisecond. */
  readonly #heard = new Map<string, number>();

  constructor(store: () => Store, clock: Clock) {
    this.#store = store;
    this.#clock = clock;
  }

  #row(key: string): { until: number; opened: number; reason: string } | null {
    const r = this.#store().readTx((q) =>
      q.prepare('SELECT until, created_at, reason FROM breakers WHERE provider = ?').get([key]),
    );
    return r === undefined
      ? null
      : { until: Number(r['until']), opened: Number(r['created_at']), reason: String(r['reason']) };
  }

  /** Everything that one sign-in is held back by, under whatever name it was billed. The vendor's outage is not its own. */
  forget(profile: string): void {
    const own = OWN.map((cause) => (cause === 'limit' ? profile : `${profile}#${cause}`));
    this.#store().tx((t) => {
      const drop = t.prepare("DELETE FROM breakers WHERE substr(provider, instr(provider, '/') + 1) = ?");
      for (const key of own) drop.run([key]);
    });
  }

  /** The vendor takes the key that this sign-in has now, so what was said of the one before does not hold. */
  accepted(t: Tx, profile: string): void {
    t.prepare("DELETE FROM breakers WHERE substr(provider, instr(provider, '/') + 1) = ?").run([
      `${profile}#sign_in`,
    ]);
  }

  /** It is shown and holds nothing back: the next good answer ends it. */
  signInLost(p: Profile): boolean {
    return this.signInLostSince(p) !== null;
  }
  signInLostSince(p: Profile): number | null {
    return this.#row(keyOf(p, 'sign_in'))?.opened ?? null;
  }

  /** What holds a profile back now; of several the one that ends last, with its own cause. */
  hold(p: Profile): Hold | null {
    const now = this.#clock.now();
    return HOLDS.flatMap((cause): Hold[] => {
      const { until = 0, reason } = this.#row(keyOf(p, cause)) ?? {};
      if (until <= now) return [];
      return [{ cause, until, ...(reason === NO_TIME ? { isGuess: true as const } : {}) }];
    }).reduce<Hold | null>((last, h) => (last === null || h.until > last.until ? h : last), null);
  }

  /** Until when a limit of the profile itself holds it back, whatever else does. Null: none does. */
  limited(p: Profile): number | null {
    const now = this.#clock.now();
    const until = Math.max(...(['limit', 'quota'] as const).map((c) => this.#row(keyOf(p, c))?.until ?? 0));
    return until > now ? until : null;
  }

  /** Whether nothing stands against the profile itself. */
  clean(p: Profile): boolean {
    const now = this.#clock.now();
    return !this.signInLost(p) && OWN.every((c) => (this.#row(keyOf(p, c))?.until ?? 0) <= now);
  }

  heard(p: Profile): ReadonlyMap<Cause, number> {
    return new Map([...OWN, 'vendor' as const].map((c) => [c, this.#heard.get(keyOf(p, c)) ?? 0]));
  }

  /**
   * Opens it until the time the provider named, however far that is, or for a minute, doubled at each failure in a row up to 15. What is
   * heard later never shortens it: that can be the answer to an older request. `unreached`: the first rest is short, and
   * those that found nobody at the same moment are one failure and not several in a row.
   */
  trip(p: Profile, cause: Cause, reason: string, stated?: number, unreached = false): void {
    const key = keyOf(p, cause);
    this.#heard.set(key, (this.#heard.get(key) ?? 0) + 1);
    const now = this.#clock.now();
    const before = this.#row(key);
    let wait = cause === 'quota' ? QUOTA_MS : unreached ? UNREACHED_MS : FIRST_MS;
    if (cause !== 'quota' && before !== null)
      wait = Math.min(LONGEST_MS, Math.max(FIRST_MS, 2 * (before.until - before.opened)));
    let until = stated === undefined ? now + wait : stated;
    if (cause === 'sign_in') until = now;
    else if (before !== null && before.until > now && (unreached || before.until >= until)) return;
    this.#store().tx((t) =>
      t
        .prepare(
          `INSERT INTO breakers (provider, state, until, reason, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (provider) DO UPDATE SET state = excluded.state, until = excluded.until,
             reason = excluded.reason, created_at = excluded.created_at`,
        )
        .run([key, STATES[cause], until, reason, now]),
    );
  }

  /**
   * A good answer closes what was open when its request began, and nothing that was heard since. False when something
   * newer stands against the profile itself.
   */
  clear(p: Profile, then: ReadonlyMap<Cause, number>): boolean {
    const newer = (c: Cause): boolean => (this.#heard.get(keyOf(p, c)) ?? 0) !== then.get(c);
    const open = [...then.keys()].filter((c) => !newer(c)).map((c) => keyOf(p, c));
    const rows = open.filter((k) => this.#row(k) !== null);
    if (rows.length > 0)
      this.#store().tx((t) => {
        const drop = t.prepare('DELETE FROM breakers WHERE provider = ?');
        for (const k of rows) drop.run([k]);
      });
    return !OWN.some(newer);
  }
}
