import type { Json } from '@xinu/proto';
import type { Where } from '@xinu/proto/house';
import { ConnectionError } from '../connections/oauth.ts';
import type { ServiceAsk, ServiceSaid } from '../connections/types.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { NearAsk, NearWay } from './accounts.ts';
import { answered, askOnce, forgetPlace, lastPlace, needsYes, noteSent, placeOf } from './near-places.ts';
import { type Answer, type Why, toNear } from './near/wire.ts';
import { type Asked, type Nears, givenUp } from './nears.ts';
import * as words from './words.ts';

/** A request that has waited longer than this for the one before it looks once more where the thing is. */
const FRESH_MS = 2_000;
/** For a question, which is asked twice. Both have room in the time that whoever asks gives them. */
const QUESTION_MS = 3_000;
/** The owner hears the same sentence about a thing once in so long. */
const AGAIN_MS = 60 * 60_000;

/** `mark`: the network in which it was heard there. `place`: the hash of its address. */
type Spot = Extract<Where, { found: 'here' }> & { at: number; mark: string; place: string };

export interface NearWayOptions {
  nears: Pick<Nears, 'ask' | 'leave' | 'leaveAll'>;
  /**
   * Asks the house where the thing with this key is now. `known`: the hash of the address where it was last. At any other
   * one the house listens longer for a second thing that says the same. Throws away from home.
   */
  where: (thing: string, known: string | null) => Promise<Where>;
  /** The network in which the server stands. Throws away from home. */
  home: () => string;
  read: <T>(fn: (r: Reader) => T) => T;
  tx: <T>(fn: (t: Tx) => T) => T;
  clock: Clock;
  /** One line for the owner, with what may be done. False: there is nowhere to say it. */
  tell: (t: Tx, line: string) => boolean;
  /** The same with "Do it" and "No". Gives the card. */
  askOwner: (t: Tx, line: string) => string | null;
}

/**
 * One request to one thing at home, for a connector that the owner has signed (R-631). It finds out where the thing is, has
 * its own process speak to it, and says what is wrong in words of ours: nothing that a thing said gets into them. The name
 * of the thing stands in what the owner reads and in no error, which a bot may read too.
 */
export class ByNear implements NearWay {
  readonly #o: NearWayOptions;
  /** The end of all that was asked of a thing so far. What is asked of it goes out in the order in which it was asked. */
  readonly #last = new Map<string, Promise<unknown>>();
  /** When the owner was told what of a thing. */
  readonly #told = new Map<string, Map<string, number>>();
  /** Ends what is asked of a thing now, also where it is only being looked for. */
  readonly #over = new Map<string, AbortController>();

  constructor(o: NearWayOptions) {
    this.#o = o;
  }

  ask(thing: string, q: ServiceAsk, what: NearAsk): Promise<ServiceSaid> {
    const over = this.#over.get(thing) ?? new AbortController();
    this.#over.set(thing, over);
    const signal = AbortSignal.any([over.signal, ...(q.signal === undefined ? [] : [q.signal])]);
    const before = this.#last.get(thing) ?? Promise.resolve();
    const work = this.#inTurn(thing, { ...q, signal }, { what, before });
    const end = Promise.allSettled([before, work]).then(() => {
      if (this.#last.get(thing) === end) this.#last.delete(thing);
      if (!this.#last.has(thing) && this.#over.get(thing) === over) this.#over.delete(thing);
    });
    this.#last.set(thing, end);
    return until(work, signal);
  }
  /** Pause: nothing that waits goes out any more, and the process that has the key ends. */
  stop(thing: string): Promise<void> {
    this.#over.get(thing)?.abort();
    this.#over.delete(thing);
    return this.#o.nears.leave(thing);
  }
  leave(t: Tx, thing: string): void {
    forgetPlace(t, thing);
    this.#told.delete(thing);
    void this.stop(thing);
  }
  /** The server is somewhere else, where the same address is another thing. */
  leaveAll(): Promise<void> {
    return this.#o.nears.leaveAll();
  }
  /** What the owner said to the question whether a thing is still theirs at another address. Null: it was not asked here. */
  answered(t: Tx, card: string, isYes: boolean): string | null {
    const found = answered(t, card, isYes, this.#o.clock.now());
    if (found === null) return null;
    return isYes ? words.goesOnThere(nameOf(found.thing)) : words.goesNowhere(nameOf(found.thing));
  }

  async #inTurn(
    thing: string,
    q: ServiceAsk,
    { what, before }: { what: NearAsk; before: Promise<unknown> },
  ): Promise<ServiceSaid> {
    const { clock } = this.#o;
    let spot = await this.#find(thing, q);
    await before;
    if (clock.elapsed() - spot.at > FRESH_MS) spot = await this.#find(thing, q);
    let a = await this.#send(thing, q, spot, what);
    // It may have another address since. Only a question is asked a second time: an act may have arrived, whatever its
    // method is.
    if ('failed' in a && a.failed === 'no_answer' && what === 'question')
      a = await this.#send(thing, q, await this.#find(thing, q), what);
    if ('failed' in a) throw this.#fault(thing, a.failed);
    return { status: a.status, body: jsonOf(a.body) };
  }

  /** Where the thing is now, heard for this one request, and nothing that may not be asked there. */
  async #find(thing: string, { headers = {}, signal }: ServiceAsk): Promise<Spot> {
    needWanted(signal);
    // Asked before the thing is looked for: a network that changes meanwhile makes the answer worth nothing.
    const mark = this.#o.home();
    const w = await this.#o.where(
      thing,
      this.#o.read((r) => lastPlace(r, thing)),
    );
    needWanted(signal);
    if (w.found !== 'here')
      throw w.found === 'none' ? silent() : this.#refused(thing, words.isTwice(nameOf(thing)));
    // The profile of `xinu-near` lets out IPv4 alone: with IPv6 two spellings of this Mac's own address get through it.
    if (w.address.includes(':')) throw this.#refused(thing, words.needsIPv4(nameOf(thing)));
    const place = placeOf(w.address);
    // Whoever has its address and its name gets its key. So with a key a new address waits for a yes.
    if (Object.keys(headers).length > 0) this.#needYes(thing, place);
    return { ...w, mark, place, at: this.#o.clock.elapsed() };
  }
  #needYes(thing: string, place: string): void {
    if (!this.#o.read((r) => needsYes(r, thing, place))) return;
    const now = this.#o.clock.now();
    this.#o.tx((t) =>
      askOnce(t, { thing, place, now }, () => this.#o.askOwner(t, words.askMoved(nameOf(thing)))),
    );
    throw new XinuError('house_refused', words.WAITS_FOR_YES);
  }

  async #send(thing: string, q: ServiceAsk, spot: Spot, what: NearAsk): Promise<Answer> {
    const { address, port, mark, place } = spot;
    const said = q.json === undefined ? null : Buffer.from(JSON.stringify(q.json));
    const url = new URL(q.url);
    const headers = Object.entries(q.headers ?? {});
    const asked: Asked = {
      ...{ address, interface: spot.interface ?? 'simulated' },
      ...{ method: q.method ?? 'GET', path: `${url.pathname}${url.search}` },
      headers: said === null ? headers : [...headers, ['content-type', 'application/json']],
      body: said?.toString('base64') ?? null,
      ...(what === 'question' ? { ms: QUESTION_MS } : {}),
    };
    needTaken(asked);
    const a = await this.#o.nears.ask(thing, { port, mark, signal: q.signal }, asked);
    // Only an answer shows that something has arrived there. After a removal nothing of the thing is written any more.
    if (('status' in a || ANSWERED.has(a.failed)) && q.signal?.aborted !== true)
      this.#o.tx((t) => {
        const isMoved = noteSent(t, { thing, place, now: this.#o.clock.now() });
        if (isMoved && headers.length === 0) this.#tell(t, thing, words.hasMoved(nameOf(thing)));
      });
    return a;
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
    this.#o.tx((t) => this.#tell(t, thing, line));
    return new XinuError('house_refused', words.NOT_SENT);
  }
  /** Once in a while, and what could not be said is said the next time. */
  #tell(t: Tx, thing: string, line: string): void {
    const now = this.#o.clock.elapsed();
    const told = this.#told.get(thing) ?? new Map<string, number>();
    if (now - (told.get(line) ?? -Infinity) < AGAIN_MS || !this.#o.tell(t, line)) return;
    this.#told.set(thing, told.set(line, now));
  }
}

/** The key begins with the type of its announcement. */
const nameOf = (thing: string): string => thing.slice(thing.indexOf(':') + 1);
/** What the program says of a device that has said something. */
const ANSWERED: ReadonlySet<Why> = new Set<Why>(['redirect', 'too_large', 'not_http']);
const silent = (): XinuError => new XinuError('house_no_answer', 'the thing did not answer');
function needWanted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw givenUp();
}
/** The program would drop a line of another form, and whoever asked would wait for nothing. */
function needTaken(q: Asked): void {
  try {
    toNear(JSON.stringify({ ...q, id: 1, op: 'send' }));
  } catch {
    throw new ConnectionError('not_supported');
  }
}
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
/** Who asked waits no longer. What has gone out already runs to its own end, and nothing else goes out. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const over = (): void => reject(silent());
    if (signal.aborted) over();
    signal.addEventListener('abort', over, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', over));
  });
}
