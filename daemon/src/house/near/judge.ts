import { BlockList } from 'node:net';
import { isOfHome, readAddress } from '../local/address.ts';
import type { WaysOut } from '../local/ways-out.ts';
import type { Why } from './wire.ts';

/** The interfaces of this Mac with their addresses, as the system lists them. */
export type Faces = Readonly<
  Record<string, readonly { address: string; cidr: string | null; internal: boolean }[] | undefined>
>;

/**
 * Why nothing may be sent to this address, or null. A connector that a bot has written speaks to the one device that its
 * owner chose, so a router, this Mac and everything outside the network of that device are refused. What cannot be known is
 * refused too: the routers when nobody has said them, and an interface that is not there.
 */
export function whyNot(
  address: string,
  o: { ways: Pick<WaysOut, 'isOne'>; faces: Faces; on: string },
): Extract<Why, 'ways_unknown' | 'router' | 'this_mac' | 'not_home'> | null {
  const read = readAddress(address);
  if (read === null) return 'not_home';
  if (isOwn(read, o.faces)) return 'this_mac';
  const isRouter = o.ways.isOne(address);
  if (isRouter === null) return 'ways_unknown';
  if (isRouter) return 'router';
  const faces = Object.hasOwn(o.faces, o.on) ? (o.faces[o.on] ?? []) : [];
  const prefixes = faces.flatMap((f) => (f.internal || f.cidr === null ? [] : [f.cidr]));
  if (prefixes.length === 0) return 'not_home';
  return isOfHome(address, { prefixes, interface: o.on }) ? null : 'not_home';
}

/** Whether a connection has left through this interface: then its own end has an address of it. */
export function isFrom(address: string, faces: Faces, on: string): boolean {
  const read = readAddress(address);
  return read !== null && Object.hasOwn(faces, on) && isOwn(read, { [on]: faces[on] });
}

/** On whichever interface. A link-local address counts without its zone: the same one twice is no device to rely on. */
function isOwn({ address, family }: { address: string; family: 4 | 6 }, faces: Faces): boolean {
  const own = new BlockList();
  for (const f of Object.values(faces).flatMap((all) => all ?? [])) {
    const read = readAddress(f.address);
    if (read !== null) own.addAddress(read.address, read.family === 4 ? 'ipv4' : 'ipv6');
  }
  return own.check(address, family === 4 ? 'ipv4' : 'ipv6');
}
