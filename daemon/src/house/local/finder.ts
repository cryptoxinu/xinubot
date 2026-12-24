import type { HouseKind } from '@xinu/proto';
import type { Candidate, Heard } from '@xinu/proto/house';
import { withDeadline } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import { shownText } from '../model.ts';
import type { HouseDriver, LocalDialer, Sign, SignSource, SignType } from '../ports.ts';
import signTypes from '../signs.json' with { type: 'json' };
import { HouseError } from './fault.ts';

const SIGNS: readonly SignType[] = signTypes;
/** Announcements come in bundles, one for each type. A list is made once they have come. */
const SETTLE_MS = 100;
/** A house has a few dozen things. Who announces more than this wants something else. One limit for all that is held. */
export const MOST = 500;
/** So many descriptions are read at a time. */
const READS = 8;

const PLAYS = ['airplay', 'cast', 'sonos'];
/** What says nothing about the thing itself. */
const ONLY_COUNTED: ReadonlySet<string> = new Set([...PLAYS, 'thread_router']);

/** The categories of HomeKit, as far as the house has a kind for them. */
const HAP_KINDS: Readonly<Record<string, HouseKind>> = {
  ...{ 3: 'fan', 4: 'garage', 5: 'light', 6: 'lock', 7: 'plug', 8: 'switch', 9: 'thermostat', 10: 'sensor' },
  ...{ 11: 'alarm', 14: 'blind', 17: 'camera', 18: 'camera', 20: 'heater', 21: 'thermostat', 26: 'speaker' },
};
const HAP_BRIDGE = '2';

interface About {
  name: string;
  maker: string;
  model: string;
  type: string;
}
export interface FinderEvents {
  candidate: (c: Candidate, gone: boolean) => void;
  heard: (h: Heard) => void;
}

/**
 * Makes candidates of what was heard (rules 6 and 7). It opens one connection to a thing at most, for the description
 * that the thing itself pointed to, and never logs in anywhere.
 */
export class Finder {
  readonly #o: { dialer: LocalDialer; clock: Clock; drivers: readonly HouseDriver[]; tell: FinderEvents };
  readonly #source: SignSource;
  readonly #signs = new Map<string, Sign>();
  readonly #about = new Map<string, About | null>();
  readonly #told = new Map<string, string>();
  /** Whose description is wanted, in the order in which they were heard. */
  readonly #wanted: Sign[] = [];
  #reads = 0;
  #heard = '';
  #timer: { cancel(): void } | null = null;
  #close: (() => void) | null = null;

  constructor(o: {
    signs: SignSource;
    dialer: LocalDialer;
    clock: Clock;
    drivers: readonly HouseDriver[];
    tell: FinderEvents;
  }) {
    this.#o = o;
    this.#source = o.signs;
  }

  start(): void {
    this.#close ??= this.#source.open(SIGNS, (s) => this.#sign(s));
  }
  stop(): void {
    this.#wanted.length = 0;
    this.#close?.();
    this.#close = null;
    this.#timer?.cancel();
  }
  search(): void {
    this.start();
    this.#source.ask();
  }
  candidate(key: string): Candidate | null {
    return this.#list().find((c) => c.key === key) ?? null;
  }
  /** After an adding or a removal, what is ours is another list. */
  again(): void {
    this.#timer ??= this.#o.clock.setTimer(SETTLE_MS, () => {
      this.#timer = null;
      this.#tell();
    });
  }

  #sign(s: Sign): void {
    const key = `${s.type}|${s.name}`;
    if (s.gone === true) this.#signs.delete(key);
    else if (this.#signs.size < MOST || this.#signs.has(key)) this.#signs.set(key, s);
    else return;
    if (s.type === 'root_device' && s.gone !== true && !this.#about.has(s.name) && this.#about.size < MOST) {
      this.#about.set(s.name, null);
      this.#wanted.push(s);
      this.#readNext();
    }
    this.again();
  }
  #readNext(): void {
    while (this.#reads < READS) {
      const s = this.#wanted.shift();
      if (s === undefined) return;
      this.#reads += 1;
      void this.#read(s).finally(() => {
        this.#reads -= 1;
        this.#readNext();
      });
    }
  }

  async #read(s: Sign): Promise<void> {
    try {
      this.#about.set(s.name, descriptionOf(await fetched(this.#o.dialer, this.#o.clock, s)));
      this.again();
    } catch {
      // It pointed to a description and does not give it. Then it is a thing without a name, which is no candidate.
    }
  }

  #hosts(): Sign[][] {
    const hosts = new Map<string, Sign[]>();
    for (const s of this.#signs.values()) hosts.set(s.host, [...(hosts.get(s.host) ?? []), s]);
    // The answer to a search names no host. It belongs to the one host that has announced itself at its address.
    for (const [host, signs] of [...hosts]) {
      if (!signs.every((s) => s.type === 'root_device')) continue;
      const address = signs[0]?.address;
      const same = [...hosts].filter(([h, ss]) => h !== host && ss.some((s) => s.address === address));
      const only = same.length === 1 ? same[0] : undefined;
      if (only === undefined || only[1].every((s) => s.type === 'root_device')) continue;
      only[1].push(...signs);
      hosts.delete(host);
    }
    return [...hosts.values()];
  }

  /** One thing is one candidate, whatever it announces (rule 7). */
  #list(): Candidate[] {
    return this.#hosts().flatMap((signs) => {
      if (isHub(signs)) return [];
      for (const d of this.#o.drivers) {
        const [found] = d.find?.(signs) ?? [];
        if (found !== undefined) return [found];
      }
      for (const { name } of SIGNS) {
        const s = signs.find((x) => x.type === name);
        const made = s === undefined ? null : this.#other(s);
        if (made !== null) return [made];
      }
      return [];
    });
  }

  /** A thing that no driver speaks to yet. It is shown with what it says of itself, and cannot be added. */
  #other(s: Sign): Candidate | null {
    if (ONLY_COUNTED.has(s.type)) return null;
    const base = { sign: s.type, driver: s.type, known: false, way: 'none' as const };
    if (s.type === 'apple_home') {
      const category = s.text['ci'] ?? '';
      const kind = HAP_KINDS[category];
      return {
        ...{ ...base, key: `${s.type}:${s.text['id'] ?? s.name}`, shown: shownText(s.text['md'] ?? s.name) },
        ...(kind === undefined ? {} : { kind }),
        ...(category === HAP_BRIDGE ? { isBridge: true as const } : {}),
      };
    }
    if (s.type === 'root_device') {
      const about = this.#about.get(s.name) ?? null;
      // A router and a television answer this search as well. Neither is a thing of the house.
      if (about === null || /:(InternetGatewayDevice|MediaRenderer|MediaServer):/.test(about.type))
        return null;
      return {
        ...{ ...base, key: `${s.type}:${s.name}`, shown: about.model === '' ? about.name : about.model },
        ...(about.maker === '' ? {} : { maker: about.maker }),
      };
    }
    return {
      ...base,
      key: `${s.type}:${s.text['bridgeid'] ?? s.text['mac'] ?? s.name}`,
      shown: shownText(s.name),
    };
  }

  #tell(): void {
    const list = new Map(this.#list().map((c) => [c.key, c]));
    for (const [key, text] of this.#told)
      if (!list.has(key)) {
        this.#told.delete(key);
        this.#o.tell.candidate(JSON.parse(text) as Candidate, true);
      }
    for (const [key, c] of list) {
      const text = JSON.stringify(c);
      if (this.#told.get(key) === text) continue;
      this.#told.set(key, text);
      this.#o.tell.candidate(c, false);
    }
    const hosts = this.#hosts();
    const count = (is: (signs: Sign[]) => boolean): number => hosts.filter(is).length;
    const heard: Heard = {
      hubs: count(isHub),
      speakers: count((signs) => !isHub(signs) && signs.some((s) => PLAYS.includes(s.type))),
      borderRouters: count((signs) => signs.some((s) => s.type === 'thread_router')),
    };
    if (JSON.stringify(heard) === this.#heard) return;
    this.#heard = JSON.stringify(heard);
    this.#o.tell.heard(heard);
  }
}

const isHub = (signs: readonly Sign[]): boolean =>
  signs.some((s) => s.type === 'thread_router') && signs.some((s) => s.type === 'airplay');

const DESCRIPTION_MS = 3_000;
const DESCRIPTION_BYTES = 64 * 1024;

/** One read of one address, without a library and without following it anywhere else. */
async function fetched(dialer: LocalDialer, clock: Clock, s: Sign): Promise<string> {
  const stop = new AbortController();
  const read = async (): Promise<string> => {
    const { stream } = await dialer.connect(s.address, s.port, { signal: stop.signal });
    try {
      const path = (s.text['path'] ?? '/').replace(/[^\x21-\x7e]/g, '');
      const host = s.address.includes(':') ? `[${s.address}]` : s.address;
      stream.write(`GET ${path} HTTP/1.0\r\nHost: ${host}:${s.port}\r\nAccept: text/xml\r\n\r\n`);
      let text = '';
      for await (const chunk of stream) {
        text += Buffer.from(chunk as Uint8Array).toString('utf8');
        if (text.length > DESCRIPTION_BYTES) break;
      }
      return text;
    } finally {
      stream.destroy();
    }
  };
  try {
    return await withDeadline(clock, DESCRIPTION_MS, read(), () => new HouseError('no_answer'));
  } finally {
    stop.abort();
  }
}

function descriptionOf(answer: string): About | null {
  if (!/^HTTP\/1\.[01] 200/.test(answer)) return null;
  const text = (name: string): string => {
    const found = new RegExp(`<${name}>([^<]{0,500})</${name}>`).exec(answer)?.[1] ?? '';
    return shownText(
      found
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&apos;', "'")
        .replaceAll('&amp;', '&'),
    );
  };
  return {
    ...{ name: text('friendlyName'), maker: text('manufacturer'), model: text('modelName') },
    type: text('deviceType'),
  };
}
