import { BlockList, isIP, isIPv4 } from 'node:net';

/** The network that the owner has called home: its on-link prefixes, and the interface that stands in it. */
export interface Home {
  /** Each as an address and the number of bits that count, of either family. */
  prefixes: readonly string[];
  /** For link-local addresses, which mean nothing without it. Null: none of them is reached. */
  interface: string | null;
  /** What routers in it say lies behind them. */
  routes?: readonly Route[];
  /** Every address of this Mac, on whatever interface. No device of the home is there. */
  own?: readonly string[];
}
/** A network behind a router of the home, as a border router announces the one of its Thread devices (R-614). */
export interface Route {
  prefix: string;
  /** The link-local address of the router, with the interface on which it was heard. */
  router: string;
  /** Until when it holds, by `Clock.elapsed`. The router says for how long, and it can take its word back. */
  until: number;
}
/** The home of the simulated house. No device of anybody has an address in it. */
export const LOOPBACK: Home = { prefixes: ['127.0.0.0/8', '::1/128'], interface: null };

/** No address at all: what holds while nobody has said where the home is, or said it too long ago. */
export const NOWHERE: Home = { prefixes: [], interface: null };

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
  // The system writes the number of the interface into the bits that are zero here. With others in them it would be a
  // second spelling of a neighbour, or of this Mac, that no list knows.
  if (family === 6 && LINK_LOCAL.check(address, 'ipv6') && !ONE_LINK.check(address, 'ipv6')) return null;
  return { address, family: family === 4 ? 4 : 6, zone: zone ?? null };
}

/** However each is written: IPv6 has many spellings of one address. The interface behind it is not looked at. */
export class Addresses {
  readonly #list = new BlockList();
  constructor(all: readonly string[]) {
    for (const text of all) {
      const read = readAddress(text);
      if (read !== null) this.#list.addAddress(read.address, read.family === 4 ? 'ipv4' : 'ipv6');
    }
  }
  has(text: string): boolean {
    const read = readAddress(text);
    return read !== null && this.#list.check(read.address, read.family === 4 ? 'ipv4' : 'ipv6');
  }
}

const LINK_LOCAL = listOf(['fe80::/10']);
const ONE_LINK = listOf(['fe80::/64']);
/** It means nothing without its interface. */
export const isLinkLocal = (a: { address: string; family: 4 | 6 }): boolean =>
  a.family === 6 && LINK_LOCAL.check(a.address, 'ipv6');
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

const PRIVATE = listOf(['fc00::/7']);
/** What a home may give out itself. */
const OWN_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'];
/** A network of a home: private in all its size, and not a part of the internet or of a provider. */
export function isPrivateNetwork(prefix: string): boolean {
  const [net = '', bits = '', ...more] = prefix.split('/');
  const read = readAddress(net);
  if (more.length > 0 || !/^\d{1,3}$/.test(bits) || read === null || read.zone !== null) return false;
  // Of the newer kind every network of a home has this size.
  if (read.family === 6 ? bits !== ONE_NETWORK : Number(bits) > 32) return false;
  return OWN_RANGES.some((range) => {
    const least = Number(range.split('/')[1]);
    return Number(bits) >= least && listOf([range]).check(read.address, read.family === 4 ? 'ipv4' : 'ipv6');
  });
}
/** The size of one network. A wider prefix would be a way to many, and Thread announces none. */
const ONE_NETWORK = '64';

/**
 * R-614: behind a router of the home. It counts for a private network of 64 bits alone, that a neighbour on the interface
 * of the home announced, and for as long as its word holds. It says nothing of who may write there: `Given` does.
 */
export function isBehindHome(text: string, home: Home, now: number): boolean {
  const read = readAddress(text);
  if (read === null || read.family !== 6 || read.zone !== null) return false;
  return (home.routes ?? []).some(({ prefix, router, until }) => {
    const [net = '', bits, ...more] = prefix.split('/');
    if (bits !== ONE_NETWORK || more.length > 0 || net.includes('%')) return false;
    if (readAddress(net)?.family !== 6) return false;
    const from = readAddress(router);
    if (from === null || from.zone === null || from.zone !== home.interface) return false;
    if (from.family !== 6 || !LINK_LOCAL.check(from.address, 'ipv6')) return false;
    return until > now && PRIVATE.check(net, 'ipv6') && listOf([prefix]).check(read.address, 'ipv6');
  });
}

/**
 * Whether an address that a device announces may lie in the home or behind a router of it. A link-local one is announced
 * without its interface. It opens nothing: the dialer still judges each datagram.
 */
export function isNear(text: string, home: Home, now: number): boolean {
  const read = readAddress(text);
  if (read === null) return false;
  const isBare = isLinkLocal(read) && read.zone === null && home.interface !== null;
  return (
    isOfHome(isBare ? `${read.address}%${String(home.interface)}` : text, home) ||
    isBehindHome(text, home, now)
  );
}
