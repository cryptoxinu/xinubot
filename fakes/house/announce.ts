import { type Socket, createSocket } from 'node:dgram';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  DnsCodec,
  DnsMessageType,
  DnsRecordClass,
  DnsRecordType,
  PtrRecord,
  Seconds,
  SrvRecord,
  TxtRecord,
} from '@matter/general';
import type { Hub } from './hub.ts';

/** What a thing that is no simulated device says of itself. */
export interface Announced {
  /** `_hap._tcp` and the like. */
  type: string;
  name: string;
  host: string;
  port?: number;
  /** Another one of the loopback network. Two things can say the same name from two of them. */
  address?: string;
  text?: Record<string, string>;
}
export interface Announcer {
  add(a: Announced): void;
  /** It says goodbye. */
  remove(a: Announced): void;
  /** It is gone without a word, as after another address was given to it. */
  vanish(a: Announced): void;
  /** Answers the search for root devices, and gives its description over HTTP. */
  root(o: { uuid: string; xml: string }): Promise<{ readonly asked: string[] }>;
  close(): Promise<void>;
}

const records = (a: Announced, seconds: number) => {
  const [name, instance] = [`${a.type}.local`, `${a.name}.${a.type}.local`];
  const text = Object.entries(a.text ?? {}).map(([k, v]) => `${k}=${v}`);
  return [
    PtrRecord(name, instance, Seconds(seconds)),
    SrvRecord(
      instance,
      { priority: 0, weight: 0, port: a.port ?? 1, target: `${a.host}.local` },
      Seconds(seconds),
    ),
    TxtRecord(instance, text, Seconds(seconds)),
  ];
};

const keyOf = (a: Announced): string => `${a.type}|${a.name}|${a.address ?? ''}`;

/** Speaks for everything in the house that only announces itself: bridges, speakers, televisions, a router. */
export function announcer(hub: Hub): Announcer {
  const all = new Map<string, Announced>();
  const servers: Server[] = [];
  const roots: { uuid: string; location: string }[] = [];
  const answer = createSocket('udp4');
  const say = (list: readonly Announced[], seconds = 120): void => {
    for (const a of list)
      mdns.say(
        DnsCodec.encode({
          messageType: DnsMessageType.Response,
          answers: records(a, seconds),
        }) as Uint8Array,
        a.address,
      );
  };
  const mdns = hub.join('mdns', (data) => {
    const m = DnsCodec.decode(data);
    if (m === undefined || !DnsMessageType.isQuery(m.messageType)) return;
    const asked = new Set(
      m.queries
        .filter((q) => q.recordType === DnsRecordType.PTR && q.recordClass === DnsRecordClass.IN)
        .map((q) => q.name),
    );
    say([...all.values()].filter((a) => asked.has(`${a.type}.local`)));
  });
  const ssdp = hub.join('ssdp', (data, address, port) => {
    if (!Buffer.from(data).toString('latin1').startsWith('M-SEARCH')) return;
    for (const { uuid, location } of roots)
      answer.send(
        [
          ...['HTTP/1.1 200 OK', 'CACHE-CONTROL: max-age=1800', 'EXT:', `LOCATION: ${location}`],
          ...['ST: upnp:rootdevice', `USN: uuid:${uuid}::upnp:rootdevice`, '', ''],
        ].join('\r\n'),
        ...[port, address],
      );
  });
  return {
    add(a) {
      all.set(keyOf(a), a);
      say([a]);
    },
    remove(a) {
      all.delete(keyOf(a));
      say([a], 0);
    },
    vanish: (a) => void all.delete(keyOf(a)),
    async root({ uuid, xml }) {
      const asked: string[] = [];
      const server = createServer((q, r) => {
        asked.push(`${q.method} ${q.url}`);
        r.writeHead(200, { 'content-type': 'text/xml' }).end(xml);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      servers.push(server);
      const { port } = server.address() as AddressInfo;
      roots.push({ uuid, location: `http://127.0.0.1:${port}/description.xml` });
      return { asked };
    },
    async close() {
      mdns.leave();
      ssdp.leave();
      await new Promise<void>((resolve) => answer.close(() => resolve()));
      for (const s of servers) {
        s.closeAllConnections();
        await new Promise<void>((resolve) => s.close(() => resolve()));
      }
    },
  };
}

const listens = (
  on: { once(e: 'error', f: (e: Error) => void): unknown },
  start: (f: () => void) => unknown,
) =>
  new Promise<void>((resolve, reject) => {
    on.once('error', reject);
    start(resolve);
  });
/** So many numbers are tried before it is no chance that they are taken. */
const TRIES = 20;

/**
 * A thing that says nothing. It counts every packet and every connection that reaches it all the same. A number that
 * is free for the one may be taken for the other, by any program of this computer: then it takes the next.
 */
export async function silentThing(first = 0): Promise<{
  readonly port: number;
  heard: number;
  close(): Promise<void>;
}> {
  const { udp, tcp, port } = await bothOn(first);
  const thing = {
    port,
    heard: 0,
    close: async () => {
      await new Promise<void>((resolve) => udp.close(() => resolve()));
      await new Promise<void>((resolve) => tcp.close(() => resolve()));
    },
  };
  udp.on('message', () => thing.heard++);
  tcp.on('connection', (s) => {
    thing.heard++;
    s.destroy();
  });
  return thing;
}
async function bothOn(first: number, tries = TRIES): Promise<{ udp: Socket; tcp: Server; port: number }> {
  const [udp, tcp] = [createSocket('udp4'), createServer()];
  try {
    await listens(udp, (f) => udp.bind(first, '127.0.0.1', f));
    const { port } = udp.address();
    await listens(tcp, (f) => tcp.listen(port, '127.0.0.1', f));
    return { udp, tcp, port };
  } catch (e) {
    udp.close();
    if (tries <= 1 || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    return bothOn(0, tries - 1);
  }
}
