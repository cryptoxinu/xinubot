import { type Breakers, profileKey } from './breakers.ts';
import type { Catalogue } from './catalogue.ts';
import type { Chain } from './chain.ts';
import type { FallbackClient } from './client.ts';
import type { Clock } from '../ports.ts';
import type { Health } from './health.ts';
import type { PriceBook } from './prices.ts';
import type { Profile, Profiles } from './profiles.ts';
import type { ModelControl, ProfileState } from './types.ts';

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
  const stateOf = (p: Profile): Pick<ProfileState, 'state' | 'until' | 'usable'> => {
    if (p.paused) return { state: 'paused', usable: false };
    if (p.signInLost) return { state: 'sign_in_lost', usable: false };
    if (breakers.signInLost(p)) return { state: 'sign_in_lost', usable: breakers.hold(p) === null };
    const hold = breakers.hold(p);
    if (hold === null) return { state: 'ok', usable: true };
    return { state: hold.state === 'quota' ? 'quota' : 'cooling', until: hold.until, usable: false };
  };
  return {
    profiles() {
      const credits = o.prices.credits();
      return o.profiles.read().profiles.map((p): ProfileState => {
        const credit = (profile: string | null): number | undefined =>
          credits.find((c) => c.provider === p.provider && c.profile === profile)?.leftMicro;
        const [own, shared] = [credit(p.profile), credit(null)];
        const quota = client.quota.get(profileKey(p));
        const fresh = quota?.resetsAt === undefined || quota.resetsAt > o.clock.now();
        return {
          ...{ provider: p.provider, profile: p.profile, ...stateOf(p) },
          ...(quota === undefined || !fresh ? {} : { quota }),
          ...(own === undefined ? {} : { creditLeftMicro: own }),
          ...(shared === undefined ? {} : { sharedCreditLeftMicro: shared }),
        };
      });
    },
    models(profile) {
      const p = o.profiles.read().profiles.find((x) => x.profile === profile);
      return p === undefined ? [] : o.catalogue.modelsOf(p);
    },
    choices: (chain, policy) => o.chain.choices(chain, policy),
    health: () => o.health.list(),
    orderChain(fn) {
      client.order = fn;
    },
  };
}
