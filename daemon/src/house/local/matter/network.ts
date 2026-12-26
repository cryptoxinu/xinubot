import {
  AddressInUseError,
  type Bytes,
  ChannelType,
  DnsCodec,
  type DnsRecord,
  DnsRecordType,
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
import { emptyGroup } from '../dialer.ts';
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
  /** The groups that could not be joined. With one of them it is heard who is there. */
  readonly #deaf = new Set<4 | 6>();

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

  /** One that hears nothing in place of a group that cannot be joined, for as long as there is another. */
  async #group(family: 4 | 6, own: readonly (4 | 6 | undefined)[]): Promise<DatagramSocket> {
    try {
      return await this.#dialer.udp('mdns', { family });
    } catch (e) {
      this.#deaf.add(family);
      const other = family === 4 ? 6 : 4;
      if (!own.includes(other) || this.#deaf.has(other)) throw e;
      return emptyGroup(family);
    }
  }

  async createUdpSocket(o: UdpSocketOptions): Promise<UdpSocket> {
    const family = o.type === 'udp4' ? 4 : 6;
    const own = this.#dialer.own().map((a) => readAddress(a)?.family);
    // Without the older kind matter.js goes on. Without the newer one it does not start, so a home where that is turned off
    // has a socket for it that reaches nobody.
    if (!own.includes(family) && (family === 4 || own.length === 0))
      throw new NoAddressAvailableError(`the home has no address of ${o.type}`);
    if (o.listeningPort === MDNS_PORT) {
      const group = await this.#group(family, own);
      const isNear = (address: string): boolean =>
        own.includes(readAddress(address)?.family) && this.#dialer.isNear(address);
      return asMatterSocket(nearOnly(group, isNear), 'mdns', this.#on());
    }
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

/** What can be written again as it was. All else, as the list of what a name does not have, may point into the old bytes. */
const KEPT = new Set([
  ...[DnsRecordType.A, DnsRecordType.AAAA],
  ...[DnsRecordType.PTR, DnsRecordType.TXT, DnsRecordType.SRV],
]);

/**
 * The group without the addresses that are not reached from here: a global one, or the newer kind in a home without it.
 * Most devices announce several addresses, and matter.js waits ten seconds at each that is refused before it takes the
 * next. So where a name has one that is near, that one alone is heard. A device with nothing else is left as it is, and
 * the adding says why it is not reached.
 */
function nearOnly(group: DatagramSocket, isNear: (address: string) => boolean): DatagramSocket {
  return {
    ...{ port: group.port, family: group.family },
    send: (data, to) => group.send(data, to),
    close: () => group.close(),
    onDatagram: (fn) => group.onDatagram((d) => fn({ ...d, data: nearAlone(d.data, isNear) })),
  };
}
const isAddress = (r: DnsRecord): boolean =>
  r.recordType === DnsRecordType.A || r.recordType === DnsRecordType.AAAA;
export function nearAlone(data: Uint8Array, isNear: (address: string) => boolean): Uint8Array {
  const m = DnsCodec.decode(data as Bytes);
  // A question may hold records too, and it is put together in another way. No address is learned from it.
  if (m === undefined || m.queries.length > 0) return data;
  const all = [...m.answers, ...m.additionalRecords] as DnsRecord[];
  const far = new Set(all.filter((r) => isAddress(r) && !isNear(String(r.value))));
  if (far.size === 0) return data;
  const near = new Set(all.filter((r) => isAddress(r) && !far.has(r)).map((r) => r.name.toLowerCase()));
  const isDropped = (r: DnsRecord): boolean => far.has(r) && near.has(r.name.toLowerCase());
  if (!all.some(isDropped)) return data;
  const kept = (records: DnsRecord[]): DnsRecord[] =>
    records.filter((r) => KEPT.has(r.recordType) && !isDropped(r));
  return DnsCodec.encode({
    ...{ transactionId: m.transactionId, messageType: m.messageType },
    ...{ answers: kept(m.answers), additionalRecords: kept(m.additionalRecords) },
  }) as Uint8Array;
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
