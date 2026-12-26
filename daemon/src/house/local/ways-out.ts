import type { Duplex } from 'node:stream';
import { Addresses, isLinkLocal, readAddress } from './address.ts';
import type { Ear } from './secrets.ts';

/** More than any home has. A longer list is a mistake. */
const MOST = 64;
/** Read once for each word of Xinu Host: it is asked before each datagram. */
type Way = { zone: string | null; at: Addresses };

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
      (w) => w.at.has(asked.address) && (asked.zone === null || w.zone === null || w.zone === asked.zone),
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
    ways.push({ zone: way.zone, at: new Addresses([way.address]) });
  }
  return ways;
}

/** The other end, for whoever stands in the place of Xinu Host. */
export function sayWaysOut(stream: Duplex, waysOut: readonly string[] | null): void {
  if (stream.writable) stream.write(`${JSON.stringify({ waysOut })}\n`);
}
