import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { isControlSite, isPrivateHost } from '../../policy/hard-blocks.ts';

/** What no request may reach, beside what the policy already calls private (rule 32). */
const REFUSED: readonly [string, number, 'ipv4' | 'ipv6'][] = [
  // Documentation, the old relay of 6to4, and the address of a cloud that answers its own machines.
  ['192.0.2.0', 24, 'ipv4'],
  ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'],
  ['192.88.99.0', 24, 'ipv4'],
  ['168.63.129.16', 32, 'ipv4'],
  // Teredo, benchmarks, ORCHID and what else the protocols keep for themselves; documentation.
  ['2001::', 23, 'ipv6'],
  ['2001:db8::', 32, 'ipv6'],
  ['3fff::', 20, 'ipv6'],
];
const refused = new BlockList();
for (const [net, prefix, family] of REFUSED) refused.addSubnet(net, prefix, family);
/** Everything that is given out for public use in IPv6. Whatever lies outside is refused. */
const publicSix = new BlockList();
publicSix.addSubnet('2000::', 3, 'ipv6');

/** An address of this Mac with the length of its network. */
export interface OwnNetwork {
  address: string;
  prefix: number;
  /** What this Mac calls its way there. */
  name?: string;
}
export const ownNetworks = (): OwnNetwork[] =>
  Object.entries(networkInterfaces()).flatMap(([name, list = []]) =>
    list.map(({ address, cidr }) => ({
      address: address.split('%')[0] ?? '',
      prefix: Number(cidr?.split('/')[1]),
      name,
    })),
  );

/** A tunnel can name the whole world as its network, and that is no neighbourhood. */
const WIDEST = { ipv4: 8, ipv6: 32 } as const;

/** A home often gets this much of IPv6 and gives each of its networks, that of the guests too, a part of it. */
const HOME_SIX = 56;

/** Why this address, as numbers, is never connected to; null for a public one. */
export function refusedAddress(ip: string, own: readonly OwnNetwork[] = []): string | null {
  const family = isIP(ip);
  if (family === 0 || ip.includes('%')) return 'no_address';
  const name = family === 4 ? 'ipv4' : 'ipv6';
  if (isPrivateHost(ip) || refused.check(ip, name)) return 'private_address';
  if (family === 6 && !publicSix.check(ip, 'ipv6')) return 'private_address';
  const near = new BlockList();
  for (const { address, prefix } of own) {
    if (isIP(address) !== family) continue;
    const longest = family === 4 ? 32 : 128;
    const known = Number.isInteger(prefix) && prefix >= WIDEST[name] && prefix <= longest;
    const most = family === 6 && publicSix.check(address, 'ipv6') ? HOME_SIX : longest;
    near.addSubnet(address, Math.min(known ? prefix : longest, most), name);
  }
  return near.check(ip, name) ? 'own_network' : null;
}

/**
 * The host as a browser reads it: numbers in any notation become an address, full-width signs become plain ones. Null
 * when it is none, or holds more than a host. One dot at the end says the same name and goes; a name with an empty part
 * is none.
 */
export function hostOf(given: string): string | null {
  const text = isIP(given) === 6 ? `[${given}]` : given;
  // What would end the host in an address, or name a zone.
  if (text === '' || text.length > 255 || /[\s/\\?#@%]/.test(text)) return null;
  if (text.startsWith('[') ? !text.endsWith(']') : text.includes(':')) return null;
  try {
    const host = new URL(`http://${text}/`).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    return host.split('.').includes('') ? null : host;
  } catch {
    return null;
  }
}

/** Why this host, as `hostOf` gives it, is not even looked up; null when it may be. */
export function refusedHost(host: string, own: readonly OwnNetwork[] = []): string | null {
  if (isIP(host) !== 0) return refusedAddress(host, own);
  if (isPrivateHost(host)) return 'private_name';
  return isControlSite(new URL(`https://${host}/`)) ? 'control_site' : null;
}
