import { BlockList } from 'node:net';
import type { Duplex } from 'node:stream';
import { isLinkLocal, readAddress } from './address.ts';
import type { Ear } from './secrets.ts';

/** More than any home has. A longer list is a mistake. */
const MOST = 64;
type Way = NonNullable<ReturnType<typeof readAddress>>;

/**
 * The addresses of the routers of the network this Mac stands in, by which a datagram leaves the home. Xinu Host says them
 * to this program alone, and they are here for one thing: to refuse them. So they go into no log and no answer, and there
 * is no way to read the list.
 */
export class WaysOut implements Ear {
  /** Null: not known, as before the first word, after one that cannot be read, and without Xinu Host. */
  #all: readonly Way[] | null = null;

  /** What Xinu Host says unasked: `{"waysOut": ["192.0.2.1", "fe80::1%en0"]}`, or null for "not known". */
  hear(line: object): void {
    if ('waysOut' in line) this.#all = waysOf(line.waysOut);
  }
  forget(): void {
    this.#all = null;
  }

  /** Null: not known. Whoever asks has to refuse then too. */
  isOne(text: string): boolean | null {
    const asked = readAddress(text);
    if (this.#all === null || asked === null) return null;
    // Without its interface a link-local address may be any of them.
    return this.#all.some(
      (w) => isSame(w, asked) && (asked.zone === null || w.zone === null || w.zone === asked.zone),
    );
  }
}

/** One that cannot be read makes the whole list unknown: to leave it out would let it through. */
function waysOf(said: unknown): Way[] | null {
  if (!Array.isArray(said) || said.length > MOST) return null;
  const ways: Way[] = [];
  for (const one of said as unknown[]) {
    const way = typeof one === 'string' ? readAddress(one) : null;
    if (way === null || (isLinkLocal(way) && way.zone === null)) return null;
    ways.push(way);
  }
  return ways;
}

/** However each is written: IPv6 has many spellings of one address. */
function isSame(a: Way, b: Way): boolean {
  if (a.family !== b.family) return false;
  const type = a.family === 4 ? 'ipv4' : 'ipv6';
  const one = new BlockList();
  one.addAddress(a.address, type);
  return one.check(b.address, type);
}

/** The other end, for whoever stands in the place of Xinu Host. */
export function sayWaysOut(stream: Duplex, waysOut: readonly string[] | null): void {
  if (stream.writable) stream.write(`${JSON.stringify({ waysOut })}\n`);
}
