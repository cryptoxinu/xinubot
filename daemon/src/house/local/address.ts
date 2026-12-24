import { BlockList, isIP, isIPv4 } from 'node:net';

/** The network that the owner has called home: its on-link prefixes, and the interface that stands in it. */
export interface Home {
  /** Each as an address and the number of bits that count, of either family. */
  prefixes: readonly string[];
  /** For link-local addresses, which mean nothing without it. Null: none of them is reached. */
  interface: string | null;
}
/** The home of the simulated house. No device of anybody has an address in it. */
export const LOOPBACK: Home = { prefixes: ['127.0.0.0/8', '::1/128'], interface: null };

const MAPPED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

/** The address without its zone, and that zone. Null for what is no address in its usual notation. */
export function readAddress(text: string): { address: string; family: 4 | 6; zone: string | null } | null {
  const [address = '', zone, ...more] = text.split('%');
  if (more.length > 0 || zone === '') return null;
  // One notation for each: no octal, no hex, no single number, no name. `isIP` takes no other.
  const family = isIP(address);
  if (family === 0) return null;
  const mapped = MAPPED.exec(address)?.[1];
  if (mapped !== undefined) return zone === undefined ? { address: mapped, family: 4, zone: null } : null;
  if (family === 4 && zone !== undefined) return null;
  return { address, family: family === 4 ? 4 : 6, zone: zone ?? null };
}

const LINK_LOCAL = listOf(['fe80::/10']);
function listOf(prefixes: readonly string[]): BlockList {
  const list = new BlockList();
  for (const p of prefixes) {
    const [net = '', bits] = p.split('/');
    list.addSubnet(net, Number(bits), isIPv4(net) ? 'ipv4' : 'ipv6');
  }
  return list;
}

/** Rule 5: inside the prefixes of the home, or link-local on its interface. Everything else is somebody else's. */
export function isOfHome(text: string, home: Home): boolean {
  const read = readAddress(text);
  if (read === null) return false;
  const { address, family, zone } = read;
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (family === 6 && LINK_LOCAL.check(address, 'ipv6'))
    return home.interface !== null && zone === home.interface;
  if (zone !== null) return false;
  return listOf(home.prefixes).check(address, type);
}
