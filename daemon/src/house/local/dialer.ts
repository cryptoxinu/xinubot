import { type Socket as UdpSocket, createSocket } from 'node:dgram';
import { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { systemClock } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Datagram, DatagramSocket, IsGiven, MatterDialer } from '../ports.ts';
import { type Home, LOOPBACK, isBehindHome, isNear, isOfHome, readAddress } from './address.ts';
import { JOIN, LEAVE, senderOf } from './hub.ts';

const isPort = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= 65_535;

/**
 * One line for each refusal, without the address: that it was refused is ours to know, where it lay is not. `given` is there
 * for a socket of the Matter driver.
 */
export function check(
  home: Home,
  log: Logger,
  { address, port }: { address: string; port: number },
  beyond?: { given: IsGiven | undefined; now: number },
): void {
  const isBeyond = (): boolean =>
    beyond?.given !== undefined && isBehindHome(address, home, beyond.now) && beyond.given(address, port);
  if (isPort(port) && (isOfHome(address, home) || isBeyond())) return;
  refuse(log, address);
}
/** `why`: it lies in the home, and is none of a device there. */
export function refuse(
  log: Logger,
  address: string,
  why?: 'router' | 'routers_not_known' | 'this_mac',
): never {
  const read = readAddress(address);
  const form = read === null ? 'no_address' : `ipv${read.family}`;
  log.info('house.dial_refused', { form, ...(why === undefined ? {} : { why }) });
  throw new XinuError('house_refused', 'this address is not one of a device in the home');
}

const bound = (s: UdpSocket, port: number, address: string, exclusive = true): Promise<void> =>
  new Promise((resolve, reject) => {
    s.once('error', reject);
    s.bind({ port, address, exclusive }, () => {
      s.off('error', reject);
      // A datagram to a device that has gone comes back as an error here. The device is known to be silent by then.
      s.on('error', () => undefined);
      resolve();
    });
  });
const ended = (s: UdpSocket): Promise<void> => new Promise((resolve) => void s.close(() => resolve()));
/** What a new socket needs before it is of use. One for which it fails is closed: open, it would keep the program. */
async function ready(s: UdpSocket, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (e) {
    await ended(s);
    throw e;
  }
}

/** A socket of the home itself. In a `group` it hears what is said to all there, on the interface of the home alone. */
export async function openSocket(
  family: 4 | 6,
  o: { port: number; address: string; group?: { address: string; on: string } },
): Promise<UdpSocket> {
  const { port, address, group } = o;
  const isShared = group !== undefined;
  const socket = createSocket(
    family === 4
      ? { type: 'udp4', reuseAddr: isShared }
      : { type: 'udp6', ipv6Only: true, reuseAddr: isShared },
  );
  await ready(socket, async () => {
    // Several programs of a Mac listen at the port of Bonjour, the system's own first.
    await bound(socket, port, address, !isShared);
    if (group === undefined) return;
    socket.addMembership(group.address, group.on);
    socket.setMulticastInterface(group.on);
    socket.setMulticastTTL(255);
  });
  return socket;
}

/** A socket whose every datagram is checked on its way out. */
export class CheckedSocket implements DatagramSocket {
  readonly port: number;
  readonly family: 4 | 6;
  readonly #s: UdpSocket;
  readonly #to: (to: { address: string; port: number } | undefined) => { address: string; port: number };
  readonly #read: (d: Datagram) => Datagram | null;
  readonly #bye: (() => Promise<void>) | undefined;
  readonly #sending = new Set<Promise<void>>();
  #closed: Promise<void> | null = null;

  constructor(o: {
    socket: UdpSocket;
    family: 4 | 6;
    to: (to: { address: string; port: number } | undefined) => { address: string; port: number };
    read?: (d: Datagram) => Datagram | null;
    bye?: () => Promise<void>;
  }) {
    this.#s = o.socket;
    this.family = o.family;
    this.port = o.socket.address().port;
    this.#to = o.to;
    this.#read = o.read ?? ((d) => d);
    this.#bye = o.bye;
  }

  async send(data: Uint8Array, to?: { address: string; port: number }): Promise<void> {
    const { address, port } = this.#to(to);
    if (this.#closed !== null) return;
    const sending = sent(this.#s, data, port, address);
    this.#sending.add(sending);
    try {
      await sending;
    } finally {
      this.#sending.delete(sending);
    }
  }

  onDatagram(fn: (d: Datagram) => void): () => void {
    const heard = (data: Buffer, from: { address: string; port: number }): void => {
      const d = this.#read({ data, address: from.address, port: from.port });
      if (d !== null) fn(d);
    };
    this.#s.on('message', heard);
    return () => void this.#s.off('message', heard);
  }

  close(): Promise<void> {
    return (this.#closed ??= this.#end());
  }
  /**
   * Node never says what became of a datagram whose socket was closed under it, and matter.js waits for that word before
   * it ends. So what is on its way goes first. A goodbye that cannot be said holds nothing up.
   */
  async #end(): Promise<void> {
    await Promise.allSettled([...this.#sending, this.#bye?.()]);
    await ended(this.#s);
  }
}

const sent = (s: UdpSocket, data: Uint8Array, port: number, address: string): Promise<void> =>
  new Promise((resolve, reject) => s.send(data, port, address, (e) => (e === null ? resolve() : reject(e))));

/** A group that nobody is in: for a family that the home does not have, and so that the loopback form hears nothing twice. */
export const emptyGroup = (family: 4 | 6 = 6): DatagramSocket => ({
  ...{ port: 5353, family },
  send: () => Promise.resolve(),
  onDatagram: () => () => undefined,
  close: () => Promise.resolve(),
});

/** Another home for a simulated house: its addresses, and for each device that has one the address here behind it. */
export interface Played {
  home(): Home;
  behind: ReadonlyMap<string, string>;
}

/**
 * The dialer of the simulated house: this machine and nothing else. `hub` is the port of its relay, which stands for the
 * group, so nothing is ever sent to a group of a real network. With `plays` an address is judged as in that home, and
 * what is let through still goes to this machine alone.
 */
export function loopbackDialer({
  log,
  hub,
  clock = systemClock,
  plays = { home: () => LOOPBACK, behind: new Map() },
}: {
  log: Logger;
  hub: number;
  clock?: Pick<Clock, 'elapsed'>;
  plays?: Played;
}): MatterDialer {
  /** Where here it goes. */
  function here(to: { address: string; port: number }, given?: IsGiven): { address: string; port: number } {
    check(plays.home(), log, to, { given, now: clock.elapsed() });
    const at = { address: plays.behind.get(to.address) ?? to.address, port: to.port };
    check(LOOPBACK, log, at);
    return at;
  }
  /** The address by which that home knows who has spoken. */
  const there = (d: Datagram): Datagram => {
    const [address] = [...plays.behind].find(([, at]) => at === d.address) ?? [d.address];
    return { ...d, address };
  };

  async function group(): Promise<DatagramSocket> {
    const socket = createSocket('udp4');
    const relay = { address: '127.0.0.1', port: hub };
    const tell = (word: Buffer): Promise<void> =>
      sent(socket, Buffer.concat([word, Buffer.from(' mdns')]), hub, relay.address);
    await ready(socket, async () => {
      await bound(socket, 0, '127.0.0.1');
      await tell(JOIN);
    });
    return new CheckedSocket({
      ...{ socket, family: 4 },
      to: (to) => (to === undefined ? relay : here(to)),
      read(d) {
        if (d.port !== hub) return d;
        const from = senderOf(d.data);
        return from === null || from.port === socket.address().port ? null : from;
      },
      bye: () => tell(LEAVE),
    });
  }

  return {
    async udp(to, { family = 4, port = 0, given } = {}) {
      if (to !== 'home') return family === 6 ? emptyGroup() : group();
      const socket = createSocket(family === 4 ? { type: 'udp4' } : { type: 'udp6', ipv6Only: true });
      await ready(socket, () => bound(socket, port, family === 4 ? '127.0.0.1' : '::1'));
      return new CheckedSocket({
        ...{ socket, family },
        to(to = { address: '', port: 0 }) {
          const isRight = readAddress(to.address)?.family === family;
          return here(isRight ? to : { address: '', port: to.port }, given);
        },
        read: there,
      });
    },
    own: () => ['127.0.0.1', '::1'],
    interface: () => plays.home().interface,
    isNear: (address) => isNear(address, plays.home(), clock.elapsed()),
  };
}

/** An end of a socket pair that whoever started this program left here. It reaches that program and nothing else. */
export const inherited = (fd: number): Duplex => new Socket({ fd, readable: true, writable: true });
