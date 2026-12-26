import type { Json } from '@xinu/proto';
import type { Where } from '@xinu/proto/house';
import { sha256Hex } from '@xinu/proto/signing';
import { ConnectionError } from '../connections/oauth.ts';
import type { ServiceAsk, ServiceSaid } from '../connections/types.ts';
import { XinuError } from '../errors.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { NearWay } from './accounts.ts';
import type { Answer, Why } from './near/wire.ts';
import type { Asked, Nears } from './nears.ts';
import * as words from './words.ts';

/** Where a thing is holds for as long as its process at most, and never past a silence. */
const PLACE_MS = 60_000;
/** `mark`: the network in which it was heard there. */
type Place = Extract<Where, { found: 'here' }> & { at: number; mark: string };

export interface NearWayOptions {
  nears: Nears;
  /** Asks the house where the thing with this key is now. Throws away from home. */
  where: (thing: string) => Promise<Where>;
  /** The network in which the server stands. Throws away from home. */
  home: () => string;
  tx: <T>(fn: (t: Tx) => T) => T;
  clock: Clock;
  /** One line for the owner, with what may be done. */
  tell: (t: Tx, line: string) => void;
}

/**
 * One request to one thing at home, for a connector that the owner has signed (R-631). It finds out where the thing is, has
 * its own process speak to it, and says what is wrong in words of ours: nothing that a thing said gets into them.
 */
export class ByNear implements NearWay {
  readonly #o: NearWayOptions;
  readonly #places = new Map<string, Place>();
  /** What the owner was told of a thing last, so that he hears it once. */
  readonly #told = new Map<string, string>();

  constructor(o: NearWayOptions) {
    this.#o = o;
  }

  async ask(thing: string, q: ServiceAsk): Promise<ServiceSaid> {
    const wasKnown = this.#known(thing) !== null;
    let a = await until(this.#send(thing, q), q.signal);
    // It may have another address since. Only what changes nothing is asked a second time.
    if ('failed' in a && a.failed === 'no_answer' && wasKnown && (q.method ?? 'GET') === 'GET')
      a = await until(this.#send(thing, q), q.signal);
    if ('failed' in a) throw this.#fault(thing, a.failed);
    this.#told.delete(thing);
    return { status: a.status, body: jsonOf(a.body) };
  }
  leave(t: Tx, thing: string): void {
    t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(thing)]);
    this.#places.delete(thing);
    this.#told.delete(thing);
    void this.#o.nears.leave(thing);
  }
  /** The server is somewhere else, where the same address is another thing. */
  async leaveAll(): Promise<void> {
    this.#places.clear();
    await this.#o.nears.leaveAll();
  }

  #known(thing: string): Place | null {
    const place = this.#places.get(thing);
    if (place === undefined || place.mark !== this.#o.home()) return null;
    return this.#o.clock.elapsed() - place.at < PLACE_MS ? place : null;
  }
  async #send(thing: string, q: ServiceAsk): Promise<Answer> {
    const place = this.#known(thing) ?? (await this.#find(thing));
    const headers = Object.entries(q.headers ?? {});
    this.#noteAddress(thing, place.address, headers.length > 0);
    const said = q.json === undefined ? null : Buffer.from(JSON.stringify(q.json));
    const url = new URL(q.url);
    const asked: Asked = {
      ...{ address: place.address, interface: place.interface ?? 'simulated' },
      ...{ method: q.method ?? 'GET', path: `${url.pathname}${url.search}` },
      headers: said === null ? headers : [...headers, ['content-type', 'application/json']],
      body: said?.toString('base64') ?? null,
    };
    const a = await this.#o.nears.ask(thing, place, asked);
    if ('failed' in a) this.#places.delete(thing);
    return a;
  }
  async #find(thing: string): Promise<Place> {
    // Asked before the thing is looked for: a network that changes meanwhile makes the answer worth nothing.
    const mark = this.#o.home();
    const w = await this.#o.where(thing);
    if (w.found !== 'here')
      throw w.found === 'none' ? silent() : this.#refused(thing, words.isTwice(nameOf(thing)));
    // The profile of `xinu-near` lets out IPv4 alone: with IPv6 two spellings of this Mac's own address get through it.
    if (w.address.includes(':')) throw this.#refused(thing, words.needsIPv4(nameOf(thing)));
    const place = { ...w, mark, at: this.#o.clock.elapsed() };
    this.#places.set(thing, place);
    return place;
  }

  #fault(thing: string, why: Why): Error {
    switch (why) {
      case 'no_answer':
        return silent();
      case 'redirect':
      case 'too_large':
      case 'not_http':
        return new ConnectionError('bad_answer');
      case 'router':
        return this.#refused(thing, words.isRouter(nameOf(thing)));
      case 'this_mac':
        return this.#refused(thing, words.isThisMac(nameOf(thing)));
      case 'ways_unknown':
        return this.#refused(thing, words.routerUnknown(nameOf(thing)));
      case 'not_home':
        return this.#refused(thing, words.isElsewhere(nameOf(thing)));
    }
  }
  #refused(thing: string, line: string): XinuError {
    if (this.#told.get(thing) !== line) {
      this.#told.set(thing, line);
      this.#o.tx((t) => this.#o.tell(t, line));
    }
    return new XinuError('house_refused', line);
  }
  /** Whoever has its address and its name gets its key. So a new address is worth a line, and no more than that. */
  #noteAddress(thing: string, address: string, hasKey: boolean): void {
    if (!hasKey) return;
    const [key, is] = [keyOf(thing), sha256Hex(address)];
    this.#o.tx((t) => {
      const was = readMeta<string | null>(t, key, null);
      if (was === is) return;
      writeMeta(t, key, is, this.#o.clock.now());
      if (was !== null) this.#o.tell(t, words.hasMoved(nameOf(thing)));
    });
  }
}

const keyOf = (thing: string): `house_near:${string}` => `house_near:${thing}`;
/** The key begins with the type of its announcement. */
const nameOf = (thing: string): string => thing.slice(thing.indexOf(':') + 1);
const silent = (): XinuError => new XinuError('house_no_answer', 'the thing did not answer');
/** A thing may answer an act with a bare word. */
function jsonOf(body: string): Json {
  const text = Buffer.from(body, 'base64').toString('utf8');
  if (text === '') return null;
  try {
    return JSON.parse(text) as Json;
  } catch {
    return text;
  }
}
/** The request itself runs to its own end: the thing has it already. Who asked waits no longer. */
function until<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  return new Promise((resolve, reject) => {
    const over = (): void => reject(silent());
    if (signal.aborted) over();
    signal.addEventListener('abort', over, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', over));
  });
}
