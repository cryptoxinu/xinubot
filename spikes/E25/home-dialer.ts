import { type Socket, createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { XinuError } from '../../daemon/src/errors.ts';
import { type Home, isOfHome, readAddress } from '../../daemon/src/house/local/address.ts';
import type { Datagram, DatagramSocket, LocalDialer } from '../../daemon/src/house/ports.ts';

/** The two groups of a home, in both families where they have one. */
export const GROUPS = {
  mdns: { 4: '224.0.0.251', 6: 'ff02::fb', port: 5353 },
  ssdp: { 4: '239.255.255.250', 6: 'ff02::c', port: 1900 },
} as const;

export interface Place extends Home {
  interface: string;
  v4: string | null;
  /** The link-local one, with its interface. */
  v6: string | null;
}

/** The interface that a home would stand on here: the first that is no loopback, no tunnel and has an address. */
export function placeHere(name?: string): Place {
  for (const [on, all = []] of Object.entries(networkInterfaces())) {
    if (name === undefined ? !/^(en|eth|enp|ens)\d/.test(on) : on !== name) continue;
    const v4 = all.find((a) => a.family === 'IPv4' && !a.internal);
    if (v4 === undefined) continue;
    const v6 = all.find((a) => a.family === 'IPv6' && a.address.startsWith('fe80:'));
    // The link-local range is reached by its interface and stands in no list of prefixes.
    const prefixes = all.flatMap((a) => (a.cidr === null || a.address.startsWith('fe80:') ? [] : [networkOf(a.cidr)]));
    return { interface: on, prefixes, v4: v4.address, v6: v6 === undefined ? null : `${v6.address}%${on}` };
  }
  throw new Error('there is no network here');
}
/** `BlockList` takes the bits that count and passes over the others. */
const networkOf = (cidr: string): string => cidr;

const sent = (s: Socket, data: Uint8Array, port: number, address: string): Promise<void> =>
  new Promise((resolve, reject) => s.send(data, port, address, (e) => (e === null ? resolve() : reject(e))));
const bound = (s: Socket, o: { port: number; address?: string; exclusive?: boolean }): Promise<void> =>
  new Promise((resolve, reject) => {
    s.once('error', reject);
    s.bind(o, () => {
      s.off('error', reject);
      s.on('error', () => undefined);
      resolve();
    });
  });

/**
 * A first form of the dialer that L92j needs: datagrams on one interface of the home, and the two groups. `refused` counts
 * what it would not send. No TCP: the profile has none either.
 */
export function homeDialer(place: Place, families: readonly (4 | 6)[] = [4, 6]): LocalDialer & { refused: () => number } {
  let refused = 0;
  const check = (address: string, port: number, family: 4 | 6): void => {
    if (isOfHome(address, place) && readAddress(address)?.family === family && port >= 1 && port <= 65_535) return;
    refused++;
    throw new XinuError('house_refused', 'this address is not in the home');
  };
  const own = [place.v4, place.v6].filter(
    (a): a is string => a !== null && families.includes(readAddress(a)?.family ?? 4),
  );
  const wrap = (
    socket: Socket,
    family: 4 | 6,
    to: (to?: { address: string; port: number }) => { address: string; port: number },
  ): DatagramSocket => {
    let closed: Promise<void> | null = null;
    const sending = new Set<Promise<void>>();
    return {
      port: socket.address().port,
      family,
      async send(data, address) {
        const { address: a, port } = to(address);
        if (closed !== null) return;
        const one = sent(socket, data, port, a);
        sending.add(one);
        await one.finally(() => sending.delete(one));
      },
      onDatagram(fn: (d: Datagram) => void) {
        const heard = (data: Buffer, from: { address: string; port: number }): void => {
          // What comes from outside the home is not even read.
          if (isOfHome(from.address, place)) fn({ data, address: from.address, port: from.port });
        };
        socket.on('message', heard);
        return () => void socket.off('message', heard);
      },
      close: () =>
        (closed ??= Promise.allSettled(sending).then(
          () => new Promise<void>((resolve) => void socket.close(() => resolve())),
        )),
    };
  };
  const make = (family: 4 | 6, reuseAddr: boolean): Socket =>
    createSocket(family === 4 ? { type: 'udp4', reuseAddr } : { type: 'udp6', ipv6Only: true, reuseAddr });
  return {
    refused: () => refused,
    own: () => own,
    interface: () => place.interface,
    connect: () => Promise.reject(new XinuError('house_refused', 'there is no TCP here')),
    async udp(to, { family = 4, port = 0 } = {}) {
      const at = families.includes(family) ? (family === 4 ? place.v4 : place.v6) : null;
      if (at === null) {
        if (family === 4) throw new Error('the home has no such address');
        // matter.js does not start without IPv6: a socket on this computer, for which every address is refused.
        const nobody = make(6, false);
        await bound(nobody, { port: to === 'home' ? port : 0, address: '::1', exclusive: true });
        const silent = wrap(nobody, 6, () => {
          refused++;
          throw new XinuError('house_refused', 'the home has no IPv6');
        });
        return to === 'home' ? silent : { ...silent, port: GROUPS[to].port, send: () => Promise.resolve() };
      }
      const socket = make(family, to === 'mdns');
      try {
        if (to === 'home') {
          await bound(socket, { port, address: at, exclusive: true });
          return wrap(socket, family, (given = { address: '', port: 0 }) => {
            check(given.address, given.port, family);
            return given;
          });
        }
        const group = GROUPS[to];
        // Several programs of a Mac listen at the port of Bonjour, the system's own first. The answers to a search of SSDP
        // come to the port that asked, so that one is our own.
        await bound(socket, { port: to === 'mdns' ? group.port : 0 });
        socket.addMembership(group[family], family === 4 ? at : `::%${place.interface}`);
        socket.setMulticastInterface(family === 4 ? at : `::%${place.interface}`);
        socket.setMulticastTTL(to === 'mdns' ? 255 : 2);
        socket.setMulticastLoopback(true);
        return wrap(socket, family, (given) => {
          if (given !== undefined) {
            check(given.address, given.port, family);
            return given;
          }
          return { address: family === 4 ? group[4] : `${group[6]}%${place.interface}`, port: group.port };
        });
      } catch (e) {
        await new Promise<void>((resolve) => void socket.close(() => resolve()));
        throw e;
      }
    },
  };
}
