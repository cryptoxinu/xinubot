import { networkInterfaces } from 'node:os';
import { isPrivateNetwork } from '../../daemon/src/house/local/address.ts';
import { HOLDS_MS, type SaidHome } from '../../daemon/src/house/local/home-news.ts';

/**
 * The home as Xinu Host would say it here, for 45 seconds: the first interface that is no loopback, no tunnel and has an
 * address. `families`: as if this computer had no others.
 */
export function placeHere(name?: string, families: readonly (4 | 6)[] = [4, 6]): SaidHome {
  for (const [on, all = []] of Object.entries(networkInterfaces())) {
    if (name === undefined ? !/^(en|eth|enp|ens)\d/.test(on) : on !== name) continue;
    const v4 = all.find((a) => a.family === 'IPv4' && !a.internal);
    if (v4 === undefined) continue;
    const v6 = all.find((a) => a.family === 'IPv6' && a.address.startsWith('fe80:'));
    // The link-local range is reached by its interface and stands in no list of prefixes, and no global one does.
    const prefixes = all.flatMap((a) => (a.cidr !== null && isPrivateNetwork(a.cidr) ? [a.cidr] : []));
    const own = Object.entries(networkInterfaces()).flatMap(([name, its = []]) =>
      its.filter((a) => !a.internal).map((a) => (a.address.startsWith('fe80:') ? `${a.address}%${name}` : a.address)),
    );
    return {
      ...{ interface: on, prefixes, routes: [], own, until: Date.now() + HOLDS_MS },
      v4: families.includes(4) ? v4.address : null,
      v6: families.includes(6) && v6 !== undefined ? `${v6.address}%${on}` : null,
    };
  }
  throw new Error('there is no network here');
}
