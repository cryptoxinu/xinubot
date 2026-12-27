import type { Profiles } from './profiles.ts';
import type { PictureMaker, PictureMakers, Prices } from './types.ts';
import { type VendorList, makersAt, vendorAt, vendorsThatMake } from './vendor-list.ts';

/** The models that make pictures, behind the keys that the owner has connected. No plan is among them. */
export function pictureMakers(o: {
  profiles: Pick<Profiles, 'read'>;
  prices: Pick<Prices, 'exact'>;
  list: VendorList;
}): PictureMakers {
  const usual = (ref: PictureMaker['ref'], output: number): number | null => {
    try {
      return o.prices.exact(ref, { input: 0, cachedRead: 0, cacheWrite: 0, output, units: {} }).micro;
    } catch {
      // No price is known, or it is too old. The request itself then says so, and nothing is sent.
      return null;
    }
  };
  return {
    now: () =>
      o.profiles
        .read()
        .profiles.filter((p) => !p.paused && !p.signInLost)
        .flatMap((p) =>
          makersAt(o.list, p).map(({ id, name, does, outputTokens }) => {
            const ref = { provider: p.provider, profile: p.profile, model: id };
            const vendor = vendorAt(o.list, p)?.name ?? p.provider;
            return { ref, vendor, name, does, usualMicro: usual(ref, outputTokens) };
          }),
        ),
    vendors: () => vendorsThatMake(o.list),
  };
}
