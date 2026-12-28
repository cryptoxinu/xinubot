import type { HouseKind } from '@xinu/proto';
import type { Candidate, Heard } from '@xinu/proto/house';
import { pause } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import { shownText } from '../model.ts';
import type { HouseDriver, Sign, SignSource, SignType } from '../ports.ts';
import signTypes from '../signs.json' with { type: 'json' };
import { readAddress } from './address.ts';

const SIGNS: readonly SignType[] = signTypes;
/** Announcements come in bundles, one for each type. A list is made once they have come. */
const SETTLE_MS = 100;
/** A house has a few dozen things. Who announces more than this wants something else. One limit for all that is held. */
export const MOST = 500;

/** Who is there answers within a fifth of a second. A second one with the same key has the same time. */
const WHERE_MS = 1_000;
/** A device that has just answered somebody else says nothing for a second. */
const WHERE_TRIES = 2;
const MOST_PLACES = 8;

const PLAYS = ['airplay', 'cast', 'sonos'];
/** What says nothing about the thing itself. */
const ONLY_COUNTED: ReadonlySet<string> = new Set([...PLAYS, 'thread_router']);

/** The categories of HomeKit, as far as the house has a kind for them. */
const HAP_KINDS: Readonly<Record<string, HouseKind>> = {
  ...{ 3: 'fan', 4: 'garage', 5: 'light', 6: 'lock', 7: 'plug', 8: 'switch', 9: 'thermostat', 10: 'sensor' },
  ...{ 11: 'alarm', 14: 'blind', 17: 'camera', 18: 'camera', 20: 'heater', 21: 'thermostat', 26: 'speaker' },
  // A door and a window that move, and what lets water run.
  ...{ 12: 'other', 13: 'other', 28: 'valve', 29: 'valve', 30: 'valve' },
};
const HAP_BRIDGE = '2';

export interface FinderEvents {
  candidate: (c: Candidate, gone: boolean) => void;
  heard: (h: Heard) => void;
}

/**
 * Makes candidates of what was heard (rules 6 and 7). It asks no thing for more than it announces: a description that lies
 * at the thing is not read (R-624).
 */
export class Finder {
  readonly #o: { clock: Clock; drivers: readonly HouseDriver[]; tell: FinderEvents };
  readonly #source: SignSource;
  readonly #signs = new Map<string, Sign>();
  readonly #told = new Map<string, string>();
  #heard = '';
  #timer: { cancel(): void } | null = null;
  #close: (() => void) | null = null;

  constructor(o: { signs: SignSource; clock: Clock; drivers: readonly HouseDriver[]; tell: FinderEvents }) {
    this.#o = o;
    this.#source = o.signs;
  }

  start(): void {
    this.#close ??= this.#source.open(SIGNS, (s) => this.#sign(s));
  }
  stop(): void {
    this.#close?.();
    this.#close = null;
    this.#timer?.cancel();
  }
  search(): Promise<void> {
    this.start();
    return this.#source.ask();
  }
  candidate(key: string): Candidate | null {
    return this.#list().find((c) => c.key === key) ?? null;
  }
  /**
   * Where the thing with this key is now. Two addresses for one key are none: one of them is somebody else. `isKnown`:
   * whether it was there before. Only then one time of listening is enough. At a new address the one that was there before
   * may be silent for a moment, and whoever only has its name seems to be alone.
   */
  async where(
    key: string,
    isKnown: (address: string) => boolean = () => false,
  ): Promise<{ address: string; port: number } | 'none' | 'twice'> {
    const type = key.split(':')[0] ?? '';
    const at = new Map<string, Spot>();
    for (let i = 0; i < WHERE_TRIES; i++) {
      const close = this.#source.hear(type, (s) => {
        if (keyOf(s) !== key || at.size >= MOST_PLACES) return;
        const port = portOf(s);
        at.set(`${s.address} ${port} ${s.host}`, { address: s.address, port, host: s.host });
      });
      await pause(this.#o.clock, WHERE_MS);
      close();
      const one = onlyOne([...at.values()]);
      if (one === 'twice' || (one !== 'none' && isKnown(one.address))) return one;
    }
    return onlyOne([...at.values()]);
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
    // It has another name now. What it called itself before is said by nobody any more, also without a goodbye.
    for (const [old, x] of this.#signs)
      if (old !== key && x.type === s.type && keyOf(x) === keyOf(s)) this.#signs.delete(old);
    if (s.gone === true) this.#signs.delete(key);
    else if (this.#signs.size < MOST || this.#signs.has(key)) this.#signs.set(key, s);
    else return;
    this.again();
  }

  #hosts(): Sign[][] {
    const hosts = new Map<string, Sign[]>();
    for (const s of this.#signs.values()) hosts.set(s.host, [...(hosts.get(s.host) ?? []), s]);
    return [...hosts.values()];
  }

  /** One thing is one candidate, whatever it announces (rule 7). */
  #list(): Candidate[] {
    return this.#hosts().flatMap((signs) => {
      // It announces itself for other apps as well, and code of ours speaks to it.
      const speaker = signs.flatMap(speakerAt)[0];
      if (speaker !== undefined) return [speaker];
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
        ...{ ...base, key: keyOf(s), shown: shownText(s.text['md'] ?? s.name) },
        ...(kind === undefined ? {} : { kind }),
        ...(category === HAP_BRIDGE ? { isBridge: true as const } : {}),
      };
    }
    return {
      ...base,
      key: keyOf(s),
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

/** From where a thing answered, and what it calls its host. */
interface Spot {
  address: string;
  port: number;
  host: string;
}
/**
 * One device answers over both families, with the same name of its host and the same port. Whatever differs in one of
 * these is a second device, and so are two addresses of one family. Only of one device IPv4 is preferred.
 */
function onlyOne(all: readonly Spot[]): { address: string; port: number } | 'none' | 'twice' {
  if (new Set(all.map((x) => `${x.host.toLowerCase()} ${x.port}`)).size > 1) return 'twice';
  const four = all.filter((x) => readAddress(x.address)?.family === 4);
  const [first, ...more] = four.length > 0 ? four : all;
  if (first === undefined) return 'none';
  return more.length > 0 ? 'twice' : { address: first.address, port: first.port };
}

/** What a thing that no driver speaks to says of itself, beside its type. */
const keyOf = (s: Sign): string => {
  const { type, name, text } = s;
  if (type === 'sonos') return `sonos:${speakerId(s) ?? name}`;
  return `${type}:${(type === 'apple_home' ? text['id'] : (text['bridgeid'] ?? text['mac'])) ?? name}`;
};
/**
 * A speaker of Sonos has the name of its room in its announcement, which changes, and its own id, which stays. An older
 * one gives only the number of its network part, of which that id is made.
 */
function speakerId({ name, text }: Sign): string | undefined {
  const all = [text['uuid'], text['info'], name].map((x) => /RINCON_[0-9A-F]{12}\d{5}/i.exec(x ?? '')?.[0]);
  const mac = /^Sonos-([0-9A-F]{12})(?:@|$)/i.exec(name)?.[1];
  const id = all.find((x) => x !== undefined) ?? (mac === undefined ? undefined : `RINCON_${mac}01400`);
  return id?.toUpperCase();
}
function speakerAt(s: Sign): Candidate[] {
  if (s.type !== 'sonos' || speakerId(s) === undefined) return [];
  const room = s.name.includes('@') ? s.name.slice(s.name.indexOf('@') + 1) : '';
  return [
    {
      ...{ key: keyOf(s), sign: s.type, driver: s.type, kind: 'speaker', maker: 'Sonos' },
      ...{ shown: shownText(room), known: false, way: 'nothing' },
    },
  ];
}
/** Where the plain interface of a speaker of Sonos is. What it announces as its port is another one, which wants a key. */
const SONOS_PORT = 1400;
function portOf({ type, port, text }: Sign): number {
  if (type !== 'sonos') return port;
  // Only the number is taken: the address is the one from which it was heard.
  const said = Number(/^http:\/\/[^/]+:(\d{1,5})\//.exec(text['location'] ?? '')?.[1] ?? SONOS_PORT);
  return said > 0 && said < 65_536 ? said : SONOS_PORT;
}
const isHub = (signs: readonly Sign[]): boolean =>
  signs.some((s) => s.type === 'thread_router') && signs.some((s) => s.type === 'airplay');
