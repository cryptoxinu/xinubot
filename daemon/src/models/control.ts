import { type Breakers, profileKey } from './breakers.ts';
import type { Catalogue } from './catalogue.ts';
import { type Chain, isSignedOut } from './chain.ts';
import type { FallbackClient } from './client.ts';
import type { Clock } from '../ports.ts';
import type { Health } from './health.ts';
import type { PriceBook } from './prices.ts';
import type { Profile, Profiles } from './profiles.ts';
import type { ModelControl, ModelRef, ProfileState, QuotaSeen } from './types.ts';

/** What was seen, without the counts whose own time of reset has passed. */
function inForce(q: QuotaSeen | undefined, now: number): QuotaSeen | null {
  if (q === undefined) return null;
  const counts = (['requests', 'tokens'] as const).flatMap((kind) => {
    const c = q[kind];
    return c === undefined || (c.resetsAt !== undefined && c.resetsAt <= now) ? [] : [[kind, c] as const];
  });
  return counts.length === 0 ? null : { ...Object.fromEntries(counts), seenAt: q.seenAt };
}

/** Whether a model can be shown a picture, as the catalogue says it. One of which nothing is known cannot. */
export function seesPictures(control: ModelControl | null, ref: ModelRef): boolean {
  const signIns = control?.profiles().filter((p) => p.provider === ref.provider) ?? [];
  return signIns
    .filter((p) => ref.profile === undefined || p.profile === ref.profile)
    .some((p) =>
      control?.models(p.profile).some((m) => m.model === ref.model && m.capabilities.includes('images')),
    );
}

/** What the part that chooses between profiles needs to know, and its way to order a chain. */
export function control(o: {
  clock: Clock;
  catalogue: Catalogue;
  chain: Chain;
  profiles: Profiles;
  breakers: Breakers;
  prices: PriceBook;
  health: Health;
  client: FallbackClient;
}): ModelControl {
  const { breakers, client } = o;
  const stateOf = (p: Profile): Pick<ProfileState, 'state' | 'until' | 'usable' | 'held'> => {
    if (p.paused) return { state: 'paused', usable: false };
    if (isSignedOut(p)) return { state: 'sign_in_lost', usable: false };
    const hold = breakers.hold(p);
    const usable = hold === null;
    const until =
      hold === null
        ? {}
        : {
            until: hold.until,
            held: { cause: hold.cause, ...(hold.isGuess === true ? { isGuess: hold.isGuess } : {}) },
          };
    if (breakers.signInLost(p)) return { state: 'sign_in_lost', ...until, usable };
    if (hold === null) return { state: 'ok', usable };
    return { state: hold.cause === 'quota' ? 'quota' : 'cooling', ...until, usable };
  };
  return {
    profiles() {
      const credits = o.prices.credits();
      return o.profiles.read().profiles.map((p): ProfileState => {
        const credit = (profile: string | null) =>
          credits.find((c) => c.provider === p.provider && c.profile === profile);
        const [own, shared] = [credit(p.profile), credit(null)];
        const quota = inForce(client.quota.get(profileKey(p)), o.clock.now());
        return {
          ...{ provider: p.provider, profile: p.profile, kind: p.kind, ...stateOf(p) },
          ...(p.kind === 'plan_login' ? { runtime: p.runtime } : {}),
          ...(p.allowance === null ? {} : { allowance: p.allowance }),
          ...(quota === null ? {} : { quota }),
          ...(own === undefined ? {} : { creditLeftMicro: own.leftMicro, creditMicro: own.loadedMicro }),
          ...(shared === undefined
            ? {}
            : { sharedCreditLeftMicro: shared.leftMicro, sharedCreditMicro: shared.loadedMicro }),
        };
      });
    },
    models(profile) {
      const p = o.profiles.read().profiles.find((x) => x.profile === profile);
      return p === undefined ? [] : o.catalogue.modelsOf(p);
    },
    runtimeOf(ref) {
      const p = o.profiles.find(ref);
      return p?.kind === 'plan_login' ? p.runtime : null;
    },
    choices: (chain, policy) => o.chain.choices(chain, policy),
    health: () => o.health.list(),
    orderChain(fn) {
      client.order = fn;
    },
  };
}
