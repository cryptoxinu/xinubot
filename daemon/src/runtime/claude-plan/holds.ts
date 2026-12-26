/**
 * What holds a plan's sign-in back, and what lets it go again: one place for every vendor's plan. A reached limit, a lost
 * sign-in and a bill that is no longer the plan's alone all stand in the breaker table of L04, which the choice of a model
 * reads, so that the next message goes to the owner's next model and not to a vendor that has just said no.
 */
import type { Breakers } from '../../models/breakers.ts';
import type { PlanProfile } from '../../models/profiles.ts';
import type { PlanRuntime } from '../../models/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { lapseBilling } from './billing.ts';

export interface PlanSignInKey {
  provider: string;
  profile: string;
}
export interface PlanHolds {
  /** Held until the time the vendor named, so a message is not sent to one that has already said no (N9). */
  limit(p: PlanSignInKey, resetsAt: number | undefined): void;
  /** The model surface reads this as `sign_in_lost`, so the owner gets a sign-in card and no dead error (N17). */
  signInLost(p: PlanSignInKey, why: string): void;
  /** How often it was lost so far. Whoever begins to use it keeps this for `signInOk`. */
  heardSignIn(p: PlanSignInKey): number;
  /**
   * The next good answer clears that mark (LN-7), so nobody goes on looking at a stale "needs sign-in". With `heard` only
   * what was known then is cleared: false when the sign-in was lost again since, for that one still stands (BR8-7).
   */
  signInOk(p: PlanSignInKey, heard?: number): boolean;
  /**
   * Holds the sign-in for the turn at hand and records the time of the lapse, so that the hold is not undone by the
   * breaker's own timer a minute later: from then on `signedBilling` reads the login as not plan-safe until the owner
   * signs a plan-only statement anew. It survives a restart (LN-23, LN-4).
   */
  billingLapsed(p: PlanSignInKey, why: string): void;
  /** Everything that holds a sign-in back, once its login is gone. */
  forget(profile: string): void;
  limitedUntil(p: PlanSignInKey): number | null;
  /** Null: it is not lost. */
  signInLostSince(p: PlanSignInKey): number | null;
}

export function planHolds(o: {
  breakers: Breakers;
  store: () => Store;
  clock: Clock;
  runtime: PlanRuntime;
}): PlanHolds {
  const { breakers, store, clock, runtime } = o;
  const of = (p: PlanSignInKey): PlanProfile => ({
    ...{ provider: p.provider, profile: p.profile, kind: 'plan_login', runtime },
    ...{ models: [], allowance: null, paused: false, signInLost: false, rev: 0, binding: 0 },
  });
  const heardSignIn = (p: PlanSignInKey): number => breakers.heard(of(p)).get('sign_in') ?? 0;
  return {
    heardSignIn,
    limit: (p, resetsAt) => breakers.trip(of(p), 'limit', 'the plan limit was reached', resetsAt),
    signInLost: (p, why) => breakers.trip(of(p), 'sign_in', why),
    signInOk: (p, heard) => {
      const now = heardSignIn(p);
      // What `clear` answers is about every cause, so it cannot say it of this one.
      breakers.clear(of(p), new Map([['sign_in', heard ?? now]]));
      return heard === undefined || heard === now;
    },
    billingLapsed: (p, why) => {
      breakers.trip(of(p), 'limit', why);
      store().tx((t) => lapseBilling(t, p.profile, clock.now()));
    },
    forget: (profile) => breakers.forget(profile),
    limitedUntil: (p) => breakers.limited(of(p)),
    signInLostSince: (p) => breakers.signInLostSince(of(p)),
  };
}
