import { type Socket, createSocket } from 'node:dgram';
import {
  AddressInUseError,
  type Bytes,
  ChannelType,
  InterfaceType,
  Network,
  type NetworkInterface,
  type NetworkInterfaceDetails,
  type UdpSocket,
  type UdpSocketOptions,
} from '@matter/general';
import type { Hub } from './hub.ts';

/** How a device behaves on the network: it can be off, it can be slow, and it counts what comes in. */
export interface Manners {
  isOff: boolean;
  /** Between a request and its answer. */
  delayMs: number;
  /** Datagrams that were sent to the device itself. What it hears as a member of a group is not in it. */
  received: number;
  /** Datagrams that the device sent to one other. */
  sent: number;
  /** Where it says that it is, when that is not this machine: the dialer that plays its home knows what lies behind. */
  at?: string;
  /** An address of the newer kind that it gives beside the one here. */
  beside?: string;
}

/** The network of one device: a socket of its own on 127.0.0.1, and the group through the relay. */
export class DeviceNetwork extends Network {
  readonly #hub: Hub;
  readonly #mac: string;
  readonly #manners: Manners;

  constructor(hub: Hub, mac: string, manners: Manners) {
    super();
    this.#hub = hub;
    this.#mac = mac;
    this.#manners = manners;
  }
  getNetInterfaces(): NetworkInterface[] {
    return [{ name: 'home', type: InterfaceType.Ethernet }];
  }
  getIpMac(): NetworkInterfaceDetails {
    const { at, beside } = this.#manners;
    return {
      mac: this.#mac,
      ...(at === undefined
        ? { ipV4: ['127.0.0.1'], ipV6: beside === undefined ? [] : [beside] }
        : { ipV4: [], ipV6: [at] }),
    };
  }

  async createUdpSocket(o: UdpSocketOptions): Promise<UdpSocket> {
    if (o.listeningPort === 5353) return this.#group(o);
    const socket = createSocket(o.type === 'udp4' ? { type: 'udp4' } : { type: 'udp6', ipv6Only: true });
    await new Promise<void>((resolve, reject) => {
      const failed = (e: NodeJS.ErrnoException): void => {
        socket.close();
        // In the words of matter.js, which then takes another number.
        reject(
          e.code === 'EADDRINUSE' ? new AddressInUseError('another program has this port', { cause: e }) : e,
        );
      };
      socket.once('error', failed);
      socket.bind(o.listeningPort ?? 0, o.type === 'udp4' ? '127.0.0.1' : '::1', () => {
        socket.off('error', failed);
        socket.on('error', () => undefined);
        resolve();
      });
    });
    return this.#own(socket, o.type === 'udp4');
  }

  #own(socket: Socket, isV4: boolean): UdpSocket {
    const manners = this.#manners;
    const sending = new Set<Promise<void>>();
    let closed: Promise<void> | null = null;
    // As in the dialer: what became of a datagram is not told any more once its socket is closed.
    const end = async (): Promise<void> => {
      await Promise.allSettled(sending);
      await new Promise<void>((resolve) => void socket.close(() => resolve()));
    };
    return {
      ...{ maxPayloadSize: 1232, port: socket.address().port },
      ...{ addMembership: () => undefined, dropMembership: () => undefined },
      onData(listener) {
        const heard = (data: Buffer, from: { address: string; port: number }): void => {
          manners.received++;
          if (manners.isOff) return;
          const hear = (): void => listener('home', from.address, from.port, data as Bytes);
          if (manners.delayMs === 0) hear();
          else setTimeout(hear, manners.delayMs);
        };
        socket.on('message', heard);
        return { close: () => Promise.resolve(void socket.off('message', heard)) };
      },
      async send(host, port, data) {
        if (manners.isOff || closed !== null) return;
        manners.sent++;
        const one = new Promise<void>((resolve, reject) =>
          socket.send(data as Uint8Array, port, host, (e) => (e === null ? resolve() : reject(e))),
        );
        sending.add(one);
        await one.finally(() => sending.delete(one));
      },
      close: () => (closed ??= end()),
      supports: (type, address) =>
        type === ChannelType.UDP && (address === undefined || isV4 === !address.includes(':')),
    };
  }

  #group(o: UdpSocketOptions): UdpSocket {
    const listeners = new Set<(data: Uint8Array, address: string, port: number) => void>();
    const manners = this.#manners;
    // The library speaks to the group in each kind of address that the device has. It is one group here, and the device
    // hears it once. One that says it is elsewhere has the newer kind alone, and still answers one asker in the older.
    const isElsewhere = manners.at !== undefined;
    const hears = o.type === (isElsewhere ? 'udp6' : 'udp4');
    const member =
      hears || isElsewhere
        ? this.#hub.join('mdns', (data, address, port) => {
            if (hears && !manners.isOff) for (const l of listeners) l(data, address, port);
          })
        : null;
    return {
      ...{ maxPayloadSize: 1500, port: 5353 },
      ...{ addMembership: () => undefined, dropMembership: () => undefined },
      onData(listener) {
        const l = (data: Uint8Array, address: string, port: number): void =>
          listener('home', address, port, data as Bytes);
        listeners.add(l);
        return { close: () => Promise.resolve(void listeners.delete(l)) };
      },
      send(host, _port, data) {
        // An answer to one asker goes to the group all the same: every member may hear it.
        if (!manners.isOff && (isElsewhere || !host.includes(':'))) member?.say(data as Uint8Array);
        return Promise.resolve();
      },
      close: () => Promise.resolve(member?.leave()),
      supports: (type) => type === ChannelType.UDP,
    };
  }
}
