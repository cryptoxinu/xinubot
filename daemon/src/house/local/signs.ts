import {
  DnsCodec,
  type DnsMessage,
  DnsMessageType,
  DnsRecordClass,
  DnsRecordType,
  type SrvRecordValue,
} from '@matter/general';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { MOST } from './finder.ts';
import type { DatagramSocket, LocalDialer, Sign, SignSource, SignType } from '../ports.ts';

const LOCAL = '.local';
/** The one search of rule 6, as UPnP writes it. */
const SEARCH = Buffer.from(
  [
    ...['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 2'],
    ...['ST: upnp:rootdevice', '', ''],
  ].join('\r\n'),
);

interface Service {
  type: SignType;
  name: string;
  srv?: SrvRecordValue;
  text: Record<string, string>;
  address: string;
  until: number;
  told: string;
}

/**
 * What the things of the house announce, heard through the dialer: Bonjour and SSDP, read here. On the owner's network
 * the system's browser does this instead (L92j); here there is no system browser that could see the simulated house.
 */
export function dialedSigns(o: { dialer: LocalDialer; clock: Clock; log: Logger }): SignSource {
  let listener: Listener | null = null;
  return {
    open(types, tell) {
      const l = new Listener(o, types, tell);
      listener = l;
      void l.open().catch((e: unknown) => o.log.error('house.listen_failed', e));
      return () => void l.close();
    },
    ask: () => listener?.ask(true),
  };
}

class Listener {
  readonly #o: { dialer: LocalDialer; clock: Clock };
  readonly #types: Map<string, SignType>;
  readonly #tell: (s: Sign) => void;
  readonly #services = new Map<string, Service>();
  #sockets: { mdns: DatagramSocket; ssdp: DatagramSocket } | null = null;
  #isClosed = false;
  /** The search came before the sockets were there. */
  #wasAsked = false;

  constructor(o: { dialer: LocalDialer; clock: Clock }, types: readonly SignType[], tell: (s: Sign) => void) {
    this.#o = o;
    this.#types = new Map(types.flatMap((t) => (t.bonjour === undefined ? [] : [[t.bonjour + LOCAL, t]])));
    this.#tell = tell;
  }

  async open(): Promise<void> {
    const joining = [this.#o.dialer.udp('mdns'), this.#o.dialer.udp('ssdp')] as const;
    try {
      const [mdns, ssdp] = await Promise.all(joining);
      this.#sockets = { mdns, ssdp };
    } catch (e) {
      // The one that was joined is of no use alone, and left open it would keep the program from ending.
      for (const j of await Promise.allSettled(joining)) if (j.status === 'fulfilled') await j.value.close();
      throw e;
    }
    const { mdns, ssdp } = this.#sockets;
    if (this.#isClosed) return this.close();
    mdns.onDatagram((d) => this.#heard(d.data, d.address));
    ssdp.onDatagram((d) => this.#answered(Buffer.from(d.data).toString('utf8'), d.address));
    this.ask(this.#wasAsked);
  }
  async close(): Promise<void> {
    this.#isClosed = true;
    const sockets = this.#sockets;
    this.#sockets = null;
    await Promise.all([sockets?.mdns.close(), sockets?.ssdp.close()]);
  }

  ask(isSearch: boolean): void {
    if (this.#sockets === null) {
      this.#wasAsked ||= isSearch;
      return;
    }
    this.#dropOld();
    this.#query([...this.#types.keys()], DnsRecordType.PTR);
    if (isSearch) void this.#sockets.ssdp.send(SEARCH).catch(() => undefined);
  }
  #dropOld(): void {
    const now = this.#o.clock.now();
    for (const [key, s] of this.#services) if (s.until < now) this.#gone(key, s);
  }
  #hasRoom(): boolean {
    if (this.#services.size >= MOST) this.#dropOld();
    return this.#services.size < MOST;
  }
  #query(names: readonly string[], recordType: DnsRecordType): void {
    if (names.length === 0) return;
    const query = DnsCodec.encode({
      ...{ messageType: DnsMessageType.Query },
      queries: names.map((name) => ({ name, recordType, recordClass: DnsRecordClass.IN })),
    }) as Uint8Array;
    void this.#sockets?.mdns.send(query).catch(() => undefined);
  }

  #heard(data: Uint8Array, address: string): void {
    const m = decoded(data);
    if (m === undefined || !DnsMessageType.isResponse(m.messageType)) return;
    const records = [...m.answers, ...m.additionalRecords];
    const touched = new Set<string>();
    for (const r of records) {
      if (r.recordType !== DnsRecordType.PTR || typeof r.value !== 'string') continue;
      const type = this.#types.get(r.name);
      if (type === undefined || !r.value.endsWith(`.${r.name}`)) continue;
      const known = this.#services.get(r.value);
      if (Number(r.ttl) === 0) {
        if (known !== undefined) this.#gone(r.value, known);
        continue;
      }
      if (known === undefined && !this.#hasRoom()) continue;
      const name = r.value.slice(0, -r.name.length - 1);
      const s = known ?? { type, name, text: {}, address, until: 0, told: '' };
      s.until = this.#o.clock.now() + Number(r.ttl);
      this.#services.set(r.value, s);
      touched.add(r.value);
    }
    for (const r of records) {
      const s = this.#services.get(r.name);
      if (s === undefined || Number(r.ttl) === 0) continue;
      if (r.recordType === DnsRecordType.SRV) s.srv = r.value as SrvRecordValue;
      else if (r.recordType === DnsRecordType.TXT) s.text = textOf(r.value as Uint8Array[]);
      else continue;
      touched.add(r.name);
    }
    const bare: string[] = [];
    for (const key of touched) {
      const s = this.#services.get(key);
      if (s?.srv === undefined) bare.push(key);
      else this.#say(s, s.srv);
    }
    // It gave its name and not where it is. That is asked once, of the group.
    for (const key of bare) this.#query([key], DnsRecordType.SRV);
  }

  #say(s: Service, srv: SrvRecordValue): void {
    const host = srv.target.replace(/\.local\.?$/i, '');
    const sign = { type: s.type.name, name: s.name, host, address: s.address, port: srv.port, text: s.text };
    const told = JSON.stringify(sign);
    if (told === s.told) return;
    s.told = told;
    this.#tell(sign);
  }
  #gone(key: string, s: Service): void {
    this.#services.delete(key);
    const { name, address, text } = s;
    this.#tell({
      ...{ type: s.type.name, name, host: '', address, port: s.srv?.port ?? 0, text, gone: true },
    });
  }

  /** An answer to the search. Only a description that lies at the device itself is of use: nobody is sent elsewhere. */
  #answered(text: string, address: string): void {
    const [first = '', ...lines] = text.split('\r\n');
    if (!/^HTTP\/1\.1 200/.test(first)) return;
    const head = new Map(
      lines.map((l) => [l.split(':', 1)[0]?.toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]),
    );
    const uuid = /^uuid:([^:]{1,64})/i.exec(head.get('usn') ?? '')?.[1];
    const url = URL.parse(head.get('location') ?? '');
    if (uuid === undefined || url?.protocol !== 'http:') return;
    if (url.hostname.replace(/^\[|\]$/g, '') !== address) return;
    this.#tell({
      ...{ type: 'root_device', name: uuid, host: `uuid:${uuid}`, address, port: Number(url.port || 80) },
      text: { path: url.pathname + url.search },
    });
  }
}

function decoded(data: Uint8Array): DnsMessage | undefined {
  try {
    return DnsCodec.decode(data);
  } catch {
    return undefined;
  }
}

/** The entries of a TXT record. Its bytes come from anybody at home, so what is no `name=value` is left out. */
function textOf(entries: readonly Uint8Array[]): Record<string, string> {
  const pairs = entries.slice(0, 40).flatMap((e) => {
    const text = Buffer.from(e).toString('utf8');
    const at = text.indexOf('=');
    return at < 1 ? [] : [[text.slice(0, at), text.slice(at + 1)]];
  });
  return Object.fromEntries(pairs) as Record<string, string>;
}
