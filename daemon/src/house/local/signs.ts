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
import { readAddress } from './address.ts';
import { MOST } from './finder.ts';
import { HouseError } from './fault.ts';
import type { DatagramSocket, LocalDialer, Sign, SignSource, SignType } from '../ports.ts';

const LOCAL = '.local';

/**
 * How macOS refuses a program the home: the group has no way for it, or the sandbox says no. Without a network there is no
 * home either, and then the dialer has refused it before.
 */
const FORBIDDEN: ReadonlySet<unknown> = new Set(['EHOSTUNREACH', 'EPERM', 'EACCES']);
const isForbidden = (e: unknown): boolean => FORBIDDEN.has((e as NodeJS.ErrnoException | null)?.code);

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
 * What the things of the house announce, heard through the dialer: Bonjour, read here. On the owner's network
 * the system's browser does this instead (L92j); here there is no system browser that could see the simulated house.
 */
export function dialedSigns(o: { dialer: LocalDialer; clock: Clock; log: Logger }): SignSource {
  let listener: Listener | null = null;
  return {
    open(types, tell) {
      const l = new Listener(o, types, tell);
      listener = l;
      l.open();
      return () => void l.close();
    },
    ask: () => listener?.ask() ?? Promise.resolve(),
    hear: (type, tell) => listener?.hear(type, tell) ?? (() => undefined),
  };
}

/** Somebody who wants to know where a thing is now, and which names it has asked for already. */
interface Ear {
  type: string;
  tell: (s: Sign) => void;
  asked: Set<string>;
}

class Listener {
  readonly #o: { dialer: LocalDialer; clock: Clock; log: Logger };
  readonly #types: Map<string, SignType>;
  readonly #tell: (s: Sign) => void;
  readonly #services = new Map<string, Service>();
  readonly #ears = new Set<Ear>();
  /** One for each kind of address that this Mac has at home: some things speak in one of them alone. */
  readonly #groups = new Map<4 | 6, DatagramSocket>();
  /** Why nothing is heard, by the kind of address. It is opened again whenever somebody is to be asked. */
  readonly #failed = new Map<4 | 6, unknown>();
  #opened: Promise<unknown> = Promise.resolve();
  #isClosed = false;

  constructor(
    o: { dialer: LocalDialer; clock: Clock; log: Logger },
    types: readonly SignType[],
    tell: (s: Sign) => void,
  ) {
    this.#o = o;
    this.#types = new Map(types.map((t) => [t.bonjour + LOCAL, t]));
    this.#tell = tell;
  }

  open(): void {
    void this.ask().catch((e: unknown) => this.#o.log.error('house.ask_failed', e));
  }
  /** Opens what is not open yet: one after another, so that no group is opened twice. */
  #openAll(): Promise<unknown> {
    this.#opened = this.#opened.then(() => {
      if (this.#isClosed) return;
      const families = new Set(this.#o.dialer.own().flatMap((a) => readAddress(a)?.family ?? []));
      return Promise.all([...families].filter((f) => !this.#groups.has(f)).map((f) => this.#open(f)));
    });
    return this.#opened;
  }
  async #open(family: 4 | 6): Promise<void> {
    try {
      const group = await this.#o.dialer.udp('mdns', { family });
      if (this.#isClosed) return void (await group.close());
      this.#groups.set(family, group);
      this.#failed.delete(family);
      group.onDatagram((d) => this.#heard(d.data, d.address));
    } catch (e) {
      this.#o.log.error('house.listen_failed', e, { family });
      this.#failed.set(family, e);
    }
  }
  async close(): Promise<void> {
    this.#isClosed = true;
    const groups = [...this.#groups.values()];
    this.#groups.clear();
    await Promise.all(groups.map((g) => g.close()));
  }

  /** Asks all at once who is there. When it could be asked in no way, it says why: an empty list would be a lie. */
  async ask(): Promise<void> {
    await this.#openAll();
    if (this.#isClosed) return;
    this.#dropOld();
    const asked = await this.#query([...this.#types.keys()], DnsRecordType.PTR);
    if (asked.some((a) => a.status === 'fulfilled')) return;
    const why = [
      ...this.#failed.values(),
      ...asked.flatMap((a): unknown[] => (a.status === 'rejected' ? [a.reason] : [])),
    ];
    if (why.some(isForbidden)) throw new HouseError('not_permitted');
    throw new Error('nobody in the home could be asked', { cause: why[0] });
  }
  hear(type: string, tell: (s: Sign) => void): () => void {
    const ear: Ear = { type, tell, asked: new Set() };
    this.#ears.add(ear);
    const names = [...this.#types].flatMap(([name, t]) => (t.name === type ? [name] : []));
    void this.#openAll().then(() => this.#query(names, DnsRecordType.PTR));
    return () => void this.#ears.delete(ear);
  }
  #dropOld(): void {
    const now = this.#o.clock.now();
    for (const [key, s] of this.#services) if (s.until < now) this.#gone(key, s);
  }
  #hasRoom(): boolean {
    if (this.#services.size >= MOST) this.#dropOld();
    return this.#services.size < MOST;
  }
  #query(
    names: readonly string[],
    ...types: readonly DnsRecordType[]
  ): Promise<PromiseSettledResult<void>[]> {
    if (names.length === 0) return Promise.resolve([]);
    const query = DnsCodec.encode({
      ...{ messageType: DnsMessageType.Query },
      queries: names.flatMap((name) =>
        types.map((recordType) => ({ name, recordType, recordClass: DnsRecordClass.IN })),
      ),
    }) as Uint8Array;
    return Promise.allSettled([...this.#groups.values()].map((g) => g.send(query)));
  }

  #heard(data: Uint8Array, address: string): void {
    const m = decoded(data);
    if (m === undefined || !DnsMessageType.isResponse(m.messageType)) return;
    const records = [...m.answers, ...m.additionalRecords];
    const touched = new Set<string>();
    /**
     * What this very answer says of the place and of who is there. What was heard before may be of another device, which had
     * the same name.
     */
    const places = new Map<string, SrvRecordValue>();
    const texts = new Map<string, Record<string, string>>();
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
      // It speaks in both kinds of address. One that went to and fro would be news each time.
      if (readAddress(address)?.family === 4) s.address = address;
      this.#services.set(r.value, s);
      touched.add(r.value);
    }
    for (const r of records) {
      const s = this.#services.get(r.name);
      if (s === undefined || Number(r.ttl) === 0) continue;
      if (r.recordType === DnsRecordType.SRV) {
        s.srv = r.value as SrvRecordValue;
        places.set(r.name, s.srv);
      } else if (r.recordType === DnsRecordType.TXT) {
        s.text = textOf(r.value as Uint8Array[]);
        texts.set(r.name, s.text);
      } else continue;
      touched.add(r.name);
    }
    const bare: string[] = [];
    for (const key of touched) {
      const s = this.#services.get(key);
      if (s === undefined) continue;
      if (s.srv !== undefined) this.#say(s, s.srv);
      if (s.srv === undefined) bare.push(key);
      const [place, text] = [places.get(key), texts.get(key)];
      const ears = [...this.#ears].filter((e) => e.type === s.type.name);
      if (place !== undefined && text !== undefined)
        for (const e of ears) e.tell({ ...signOf(s, place), text, address });
      // Both in one answer, or it counts for nobody. Each asks for that once, so that no two of us talk for ever.
      else if (ears.some((e) => !e.asked.has(key))) {
        for (const e of ears) e.asked.add(key);
        void this.#query([key], DnsRecordType.SRV, DnsRecordType.TXT);
      }
    }
    // It gave its name and not where it is. That is asked once, of the group.
    for (const key of bare) void this.#query([key], DnsRecordType.SRV);
  }

  #say(s: Service, srv: SrvRecordValue): void {
    const sign = signOf(s, srv);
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
}

const signOf = (s: Service, srv: SrvRecordValue): Sign => ({
  ...{ type: s.type.name, name: s.name, host: srv.target.replace(/\.local\.?$/i, '') },
  ...{ address: s.address, port: srv.port, text: s.text },
});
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
