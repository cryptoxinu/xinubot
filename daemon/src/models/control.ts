import { type Breakers, profileKey, vendorKey } from './breakers.ts';
import type { FallbackClient } from './client.ts';
import type { Health } from './health.ts';
import type { PriceBook } from './prices.ts';
import type { Profile, Profiles } from './profiles.ts';
import type { ModelControl, ProfileState } from './types.ts';

/** What the part that chooses between profiles needs to know, and its way to order a chain. */
export function control(o: {
  profiles: Profiles;
  breakers: Breakers;
  prices: PriceBook;
  health: Health;
  client: FallbackClient;
}): ModelControl {
  const { breakers, client } = o;
  const stateOf = (p: Profile): Pick<ProfileState, 'state' | 'until'> => {
    if (p.paused) return { state: 'paused' };
    if (p.signInLost || breakers.signInLost(p)) return { state: 'sign_in_lost' };
    const open = [breakers.open(profileKey(p)), breakers.open(vendorKey(p))]
      .filter((b) => b !== null)
      .sort((a, b) => b.until - a.until)[0];
    if (open === undefined) return { state: 'ok' };
    return { state: open.state === 'quota' ? 'quota' : 'cooling', until: open.until };
  };
  return {
    profiles() {
      const all = o.profiles.read().profiles;
      const credits = o.prices.credits();
      return all.map((p): ProfileState => {
        const alone = all.filter((x) => x.provider === p.provider).length === 1;
        const credit = credits.find(
          (c) => c.provider === p.provider && (c.profile === p.profile || (c.profile === null && alone)),
        );
        const quota = client.quota.get(profileKey(p));
        return {
          ...{ provider: p.provider, profile: p.profile, ...stateOf(p) },
          ...(quota === undefined ? {} : { quota }),
          ...(credit === undefined ? {} : { creditLeftMicro: credit.leftMicro }),
        };
      });
    },
    health: () => o.health.list(),
    orderChain(fn) {
      client.order = fn;
    },
  };
}
