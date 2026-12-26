import {
  AddressInUseError,
  type Bytes,
  ChannelType,
  InterfaceType,
  Network,
  NetworkError,
  NoAddressAvailableError,
  type NetworkInterface,
  type NetworkInterfaceDetails,
  type UdpSocket,
  type UdpSocketOptions,
} from '@matter/general';
import { XinuError } from '../../../errors.ts';
import type { DatagramSocket, MatterDialer } from '../../ports.ts';
import { readAddress } from '../address.ts';
import type { Given } from './given.ts';

/** The name under which matter.js knows a home whose interface has none of its own. */
const HOME = 'home';
const MDNS_PORT = 5353;
/** What a home carries in one datagram without cutting it: Matter's own limit, and mDNS's. */
const MOST = { home: 1232, mdns: 1500 } as const;

/**
 * The network as matter.js sees it: datagrams through `LocalDialer` and nothing else. It gets no TCP and no list of this
 * machine's interfaces, so what it could reach is what the dialer lets through. `given` says which addresses behind a router
 * a device has given.
 */
export class HouseNetwork extends Network {
  readonly #dialer: MatterDialer;
  readonly #given: Given;

  constructor(dialer: MatterDialer, given: Given) {
    super();
    this.#dialer = dialer;
    this.#given = given;
  }

  /**
   * The one interface, by its real name. matter.js writes the name of the interface on which it heard of a link-local
   * address behind that address, and under any other name the system finds no way to it.
   */
  #on(): string {
    return this.#dialer.interface() ?? HOME;
  }

  getNetInterfaces(): NetworkInterface[] {
    return [{ name: this.#on(), type: InterfaceType.Ethernet }];
  }

  getIpMac(): NetworkInterfaceDetails {
    const own = this.#dialer.own();
    const of = (family: 4 | 6): string[] => own.filter((a) => readAddress(a)?.family === family);
    // Only a device that announces itself needs its hardware address. A controller does not, and it says none.
    return { mac: '02:00:00:00:00:00', ipV4: of(4), ipV6: of(6) };
  }

  async createUdpSocket(o: UdpSocketOptions): Promise<UdpSocket> {
    const family = o.type === 'udp4' ? 4 : 6;
    const own = this.#dialer.own().map((a) => readAddress(a)?.family);
    // Without the older kind matter.js goes on. Without the newer one it does not start, so a home where that is turned off
    // has a socket for it that reaches nobody.
    if (!own.includes(family) && (family === 4 || own.length === 0))
      throw new NoAddressAvailableError(`the home has no address of ${o.type}`);
    if (o.listeningPort === MDNS_PORT)
      return asMatterSocket(await this.#dialer.udp('mdns', { family }), 'mdns', this.#on());
    try {
      const [port, given] = [o.listeningPort ?? 0, this.#given];
      const socket = await this.#dialer.udp('home', { family, port, given: given.has });
      return asMatterSocket(socket, 'home', this.#on(), given);
    } catch (e) {
      // matter.js wants one number for both kinds of address. Told in its own words that another program has it, it
      // takes the next. Any other error ends the start, and with it the pairing.
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      throw new AddressInUseError('another program has this port', { cause: e });
    }
  }
}

const isGroup = (address: string): boolean => address === '224.0.0.251' || /^ff02::fb(%|$)/i.test(address);

const isRefusal = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_refused';

function asMatterSocket(socket: DatagramSocket, to: 'mdns' | 'home', on: string, given?: Given): UdpSocket {
  return {
    maxPayloadSize: MOST[to],
    port: socket.port,
    addMembership: () => undefined,
    dropMembership: () => undefined,
    onData(listener) {
      const off = socket.onDatagram((d) => listener(on, d.address, d.port, d.data as Bytes));
      return {
        close: () => {
          off();
          return Promise.resolve();
        },
      };
    },
    async send(address, port, data) {
      const bytes = data as Uint8Array;
      try {
        await (to === 'mdns' && isGroup(address)
          ? socket.send(bytes)
          : socket.send(bytes, { address, port }));
        given?.told(address, port, 'went');
      } catch (e) {
        if (isRefusal(e)) given?.told(address, port, 'refused');
        throw new NetworkError('the datagram was not sent', { cause: e });
      }
    },
    close: () => socket.close(),
    supports: (type, address) =>
      type === ChannelType.UDP && (address === undefined || readAddress(address)?.family === socket.family),
  };
}
