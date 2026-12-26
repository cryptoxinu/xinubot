import type { Duplex } from 'node:stream';
import type { Clock } from '../../ports.ts';
import { type Home, NOWHERE, isLinkLocal, isPrivateNetwork, readAddress } from './address.ts';
import type { Ear } from './secrets.ts';

/** How long one word of Xinu Host holds. It says it anew every 30 seconds. */
export const HOLDS_MS = 45_000;
/** The time of day may have been set back a little on the way. */
const SLIP_MS = 1_000;
/** More than any home has. */
const MOST = 16;
/** A Mac with many virtual machines has dozens. */
const MOST_OWN = 256;

/** Where this Mac stands in the home. */
export interface Place {
  interface: string;
  /** Its private address of the older kind, or null. */
  v4: string | null;
  /** Its link-local one, with the interface behind it, or null. */
  v6: string | null;
}
/** The line of Xinu Host, as `HouseKeeper.swift` writes it. */
export interface SaidHome extends Place {
  prefixes: readonly string[];
  routes: readonly { prefix: string; router: string }[];
  /** Every address of this Mac but the loopback ones, on whatever interface. */
  own: readonly string[];
  /** The time of day in milliseconds after which none of it holds any more. */
  until: number;
}

interface Known {
  place: Place;
  prefixes: readonly string[];
  routes: SaidHome['routes'];
  own: readonly string[];
  until: number;
  /** The same end by the clock that nobody can set. */
  end: number;
}

/**
 * The home as Xinu Host reads it from the system: its networks, the interface that stands in it, and what routers in it
 * say lies behind them. It comes over the pair of descriptors that Xinu Host made for this program alone, and all of it is
 * judged here once more. While it is not known, or known no longer, there is no address that may be reached.
 */
export class HomeNews implements Ear {
  readonly #clock: Pick<Clock, 'now' | 'elapsed'>;
  #known: Known | null = null;
  readonly #waiting = new Set<(place: Place) => void>();

  constructor(clock: Pick<Clock, 'now' | 'elapsed'>) {
    this.#clock = clock;
  }

  /** `{"home": {…}}`, or null for "not known". */
  hear(line: object): void {
    if (!('home' in line)) return;
    this.#known = this.#read(line.home);
    const { place } = this;
    if (place !== null) for (const fn of [...this.#waiting]) fn(place);
  }
  forget(): void {
    this.#known = null;
  }

  /** Runs with the place each time that it is said, until the answer is called. */
  onPlace(fn: (place: Place) => void): () => void {
    this.#waiting.add(fn);
    return () => void this.#waiting.delete(fn);
  }
  get place(): Place | null {
    return this.#now()?.place ?? null;
  }
  /** What the dialer asks before each datagram. */
  home = (): Home => {
    const known = this.#now();
    if (known === null) return NOWHERE;
    const { place, prefixes, routes, own, end } = known;
    return { prefixes, own, interface: place.interface, routes: routes.map((r) => ({ ...r, until: end })) };
  };

  #now(): Known | null {
    const k = this.#known;
    return k !== null && this.#clock.now() < k.until && this.#clock.elapsed() < k.end ? k : null;
  }

  /** One part that is not as it must be makes all of it unknown. */
  #read(said: unknown): Known | null {
    if (!isSaid(said)) return null;
    const left = said.until - this.#clock.now();
    // A word that lay in the channel for long is an old one, and none can speak for a later day.
    if (!(left > 0 && left <= HOLDS_MS + SLIP_MS)) return null;
    const { interface: on, v4, v6, prefixes, routes, own, until } = said;
    return {
      place: { interface: on, v4, v6 },
      prefixes,
      routes,
      own,
      until,
      end: this.#clock.elapsed() + Math.min(left, HOLDS_MS),
    };
  }
}

/** The first place that is known. Until then nothing of the house starts. */
export const firstPlace = (news: HomeNews): Promise<Place> =>
  new Promise((resolve) => {
    if (news.place !== null) return resolve(news.place);
    const off = news.onPlace((place) => {
      off();
      resolve(place);
    });
  });
export const isSamePlace = (a: Place, b: Place): boolean =>
  a.interface === b.interface && a.v4 === b.v4 && a.v6 === b.v6;

/** The name of an interface, and none of a tunnel: what lies behind one is not the home. */
const isInterface = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-z]{2,8}\d{1,3}$/.test(v) &&
  !/^(?:utun|ipsec|ppp|tun|tap|gif|stf|wg|lo)/.test(v);

function isSaid(v: unknown): v is SaidHome {
  if (typeof v !== 'object' || v === null) return false;
  const said = v as Partial<Record<keyof SaidHome, unknown>>;
  const { interface: on, v4, v6, prefixes, routes, own, until } = said;
  if (!isInterface(on) || typeof until !== 'number') return false;
  if (v4 === null ? v6 === null : !(typeof v4 === 'string' && isOwnV4(v4))) return false;
  if (v6 !== null && !(typeof v6 === 'string' && isNeighbour(v6, on))) return false;
  if (!isShortList(prefixes) || !isShortList(routes)) return false;
  if (!Array.isArray(own) || own.length > MOST_OWN) return false;
  if (!own.every((a) => typeof a === 'string' && readAddress(a) !== null)) return false;
  return (
    prefixes.every((p) => typeof p === 'string' && isPrivateNetwork(p)) && routes.every((r) => isRoute(r, on))
  );
}
const isShortList = (v: unknown): v is readonly unknown[] => Array.isArray(v) && v.length <= MOST;
const isOwnV4 = (a: string): boolean => readAddress(a)?.family === 4 && isPrivateNetwork(`${a}/32`);
/** On the interface of the home, and in this one notation: link-local, with the interface behind it. */
function isNeighbour(text: string, on: string): boolean {
  const read = readAddress(text);
  return read !== null && isLinkLocal(read) && read.zone === on;
}
/** R-614 judges it again for each datagram. */
function isRoute(v: unknown, on: string): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const { prefix, router } = v as { prefix?: unknown; router?: unknown };
  if (typeof prefix !== 'string' || typeof router !== 'string') return false;
  return prefix.includes(':') && isPrivateNetwork(prefix) && isNeighbour(router, on);
}

/** The other end, for whoever stands in the place of Xinu Host. */
export function sayHome(stream: Duplex, home: SaidHome | null): void {
  if (stream.writable) stream.write(`${JSON.stringify({ home })}\n`);
}
