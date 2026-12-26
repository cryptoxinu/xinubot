import type { HouseKind } from '@xinu/proto';
import type { Candidate, Heard } from '@xinu/proto/house';
import type { Clock } from '../../ports.ts';
import { shownText } from '../model.ts';
import type { HouseDriver, Sign, SignSource, SignType } from '../ports.ts';
import signTypes from '../signs.json' with { type: 'json' };

const SIGNS: readonly SignType[] = signTypes;
/** Announcements come in bundles, one for each type. A list is made once they have come. */
const SETTLE_MS = 100;
/** A house has a few dozen things. Who announces more than this wants something else. One limit for all that is held. */
export const MOST = 500;

const PLAYS = ['airplay', 'cast', 'sonos'];
/** What says nothing about the thing itself. */
const ONLY_COUNTED: ReadonlySet<string> = new Set([...PLAYS, 'thread_router']);

/** The categories of HomeKit, as far as the house has a kind for them. */
const HAP_KINDS: Readonly<Record<string, HouseKind>> = {
  ...{ 3: 'fan', 4: 'garage', 5: 'light', 6: 'lock', 7: 'plug', 8: 'switch', 9: 'thermostat', 10: 'sensor' },
  ...{ 11: 'alarm', 14: 'blind', 17: 'camera', 18: 'camera', 20: 'heater', 21: 'thermostat', 26: 'speaker' },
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
