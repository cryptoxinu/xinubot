import type { Json } from '@xinu/proto';
import type { Where } from '@xinu/proto/house';
import { ConnectionError } from '../connections/oauth.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { NearAsk, NearQuestion, NearSaid, NearWay } from './accounts.ts';
import {
  type Thing,
  answered,
  askOnce,
  forgetPlace,
  lastPlace,
  needsYes,
  noteGoes,
  noteSent,
  placeOf,
  sayMoved,
} from './near-places.ts';
import { type Answer, type Why, toNear } from './near/wire.ts';
import { type Aim, type Asked, type Home, type Last, type Nears, givenUp } from './nears.ts';
import * as words from './words.ts';

/** What was heard longer ago than this is no word on where a thing is. Then it is looked for once more. */
const FRESH_MS = 2_000;
/** For a question, which is asked twice. Both have room in the time that whoever asks gives them. */
const QUESTION_MS = 3_000;
/** The owner hears the same sentence about a thing once in so long. */
const AGAIN_MS = 60 * 60_000;

/** `at`: when it was heard there. `place`: the hash of its address. */
type Spot = Extract<Where, { found: 'here' }> & { at: number; place: string };
/** One request, from the moment when somebody asked for it. */
interface One {
  thing: string;
  q: NearQuestion;
  what: NearAsk;
  /** The end of the time that whoever asked has, by `elapsed`. */
  until: number;
  /** The network of whoever asked. In another one, or in the same one a second time, nothing of this goes on. */
  home: Home;
}

export interface NearWayOptions {
  nears: Pick<Nears, 'ask' | 'leave' | 'leaveAll'>;
  /**
   * Asks the house where the thing with this key is now. `known`: the hash of the address where it was last. At any other
   * one the house listens longer for a second thing that says the same. Throws away from home.
   */
  where: (thing: string, known: string | null) => Promise<Where>;
  /** The network in which the server stands. Throws away from home. */
  home: () => Home;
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
  /** Where a speaker of a maker of ours was heard, for the requests that follow each other within the same breath. */
  readonly #spots = new Map<string, { spot: Spot; turn: number }>();
  /** Ends what is asked of a thing now, also where it is only being looked for. */
  readonly #over = new Map<string, AbortController>();

  constructor(o: NearWayOptions) {
    this.#o = o;
  }

  home = (): Home => this.#o.home();
  ask(thing: string, q: NearQuestion, what: NearAsk, until: number, home: Home): Promise<NearSaid> {
    const over = this.#over.get(thing) ?? new AbortController();
    this.#over.set(thing, over);
    const signal = AbortSignal.any([over.signal, ...(q.signal === undefined ? [] : [q.signal])]);
    const before = this.#last.get(thing) ?? Promise.resolve();
    const work = this.#inTurn({ thing, q: { ...q, signal }, what, until, home }, before);
    const end = Promise.allSettled([before, work]).then(() => {
      if (this.#last.get(thing) === end) this.#last.delete(thing);
      if (!this.#last.has(thing) && this.#over.get(thing) === over) this.#over.delete(thing);
    });
    this.#last.set(thing, end);
    return unless(work, signal);
  }
  /** Pause: nothing that waits goes out any more, and the process that has the key ends. */
  stop(thing: string): Promise<void> {
    this.#spots.delete(thing);
    this.#over.get(thing)?.abort();
    this.#over.delete(thing);
    return this.#o.nears.leave(thing);
  }
  leave(t: Tx, thing: string): void {
    forgetPlace(t, thing);
    this.#told.delete(thing);
    void this.stop(thing);
  }
  /** The server is somewhere else, where the same address is another thing. Nothing that was asked for goes on there. */
  leaveAll(): Promise<void> {
    for (const over of this.#over.values()) over.abort();
    this.#over.clear();
    this.#spots.clear();
    return this.#o.nears.leaveAll();
  }
  /** What the owner said to the question whether a thing is still theirs at another address. Null: it was not asked here. */
  answered(t: Tx, card: string, isYes: boolean): string | null {
    const found = answered(t, card, isYes, this.#o.clock.now());
    if (found === null) return null;
    return isYes ? words.goesOnThere(bareName(found.thing)) : words.goesNowhere(bareName(found.thing));
  }

  async #inTurn(one: One, before: Promise<unknown>): Promise<NearSaid> {
    let spot = this.#justHeard(one) ?? (await this.#find(one));
    await before;
    let a = await this.#send(one, spot);
    // It may have another address since. Only a question is asked a second time: an act may have arrived, whatever its
    // method is.
    // A picture that did not come is followed by the next one.
    const isAgain = one.what === 'question' && one.q.isPicture !== true;
    if ('failed' in a && a.failed === 'no_answer' && isAgain) {
      spot = await this.#find(one);
      a = await this.#send(one, spot);
    }
    if ('failed' in a) {
      this.#spots.delete(one.thing);
      throw this.#fault(one, a.failed);
    }
    const { status, seal } = a;
    const said =
      one.q.isPicture === true
        ? { body: null, bytes: Buffer.from(a.body, 'base64') }
        : { body: jsonOf(a.body) };
    return { status, ...said, ...(seal === undefined ? {} : { seal }) };
  }
  /** Not looked for again while what was heard is still fresh. For a connector of a bot each request looks for itself. */
  #justHeard({ thing, q, home }: One): Spot | null {
    const last = hasOurs(q) ? this.#spots.get(thing) : undefined;
    if (last?.turn !== home.turn || this.#o.clock.elapsed() - last.spot.at > FRESH_MS) return null;
    return last.spot;
  }
  #needWanted({ q, home, until }: One): void {
    if (q.signal?.aborted === true || this.#o.clock.elapsed() >= until) throw givenUp();
    if (this.#o.home().turn !== home.turn)
      throw new XinuError('house_away', 'the server stands in another network now');
  }

  /** Where the thing is now, heard for this one request, and nothing that may not be asked there. */
  async #find(one: One): Promise<Spot> {
    this.#needWanted(one);
    const { thing } = one;
    const of = { thing, mark: one.home.mark };
    const w = await this.#o.where(
      thing,
      this.#o.read((r) => lastPlace(r, of)),
    );
    this.#needWanted(one);
    if (w.found !== 'here')
      throw w.found === 'none' ? silent() : this.#refused(thing, words.isTwice(nameOf(one)));
    // Xinu Host connects to numeric IPv4 devices only.
    if (w.address.includes(':')) throw this.#refused(thing, words.needsIPv4(nameOf(one)));
    const place = placeOf(w.address);
    // Whoever has its address and its name gets its key. So with a key a new address waits for a yes.
    if (hasKey(one)) this.#needYes(of, place);
    const spot = { ...w, place, at: this.#o.clock.elapsed() };
    if (hasOurs(one.q)) this.#spots.set(thing, { spot, turn: one.home.turn });
    return spot;
  }
  #needYes(of: Thing, place: string): void {
    if (!this.#o.read((r) => needsYes(r, of, place))) return;
    const now = this.#o.clock.now();
    this.#o.tx((t) =>
      askOnce(t, { ...of, place, now }, () => this.#o.askOwner(t, words.askMoved(bareName(of.thing)))),
    );
    throw new XinuError('house_refused', words.WAITS_FOR_YES);
  }

  /** It is looked for once more whenever its program was not ready in time, as long as whoever asked has any left. */
  async #send(one: One, spot: Spot): Promise<Answer> {
    let retried = false;
    for (let at = spot; ; at = await this.#find(one)) {
      const a = await this.#sendTo(one, at);
      if (a !== 'again') return a;
      // If the read itself outlasts a fresh address twice, give up without writing.
      if (one.q.checks !== undefined && retried) {
        await one.q.checks[0]?.accept(null);
        throw givenUp();
      }
      retried = true;
    }
  }
  async #sendTo(one: One, { address, port, place, at, interface: on }: Spot): Promise<Answer | 'again'> {
    const { thing, q, home, until, what } = one;
    const { clock, nears, tx } = this.#o;
    const asked = request(q, what, address, on);
    const of = { thing, mark: home.mark, place };
    let takeBack: (t: Tx) => void = () => undefined;
    // Another request may have gone out since this one was judged, and its program may have taken its time to start.
    const last = (): Last => {
      if (clock.elapsed() - at > FRESH_MS) return 'again';
      q.beforeSend?.();
      if (!hasKey(one)) return 'go';
      return tx((t) => {
        if (needsYes(t, of, place)) return 'again';
        takeBack = noteGoes(t, { ...of, now: clock.now() });
        return 'go';
      });
    };
    const fresh = (): Last => {
      if (clock.elapsed() - at > FRESH_MS) return 'again';
      return hasKey(one) && this.#o.read((r) => needsYes(r, of, place)) ? 'again' : 'go';
    };
    const aim: Aim = { port, home, until, last, fresh, signal: q.signal };
    if (q.checks !== undefined) {
      if (hasKey(one) || q.soap === undefined || q.checks.some((c) => c.question.soap === undefined))
        throw new ConnectionError('not_supported');
      aim.checks = q.checks.map((check) => ({
        question: request(check.question, 'question', address, on),
        accept: (a) => check.accept('failed' in a ? null : { status: a.status, body: jsonOf(a.body) }),
      }));
    }
    const a = await nears.ask(thing, aim, asked);
    // After a removal nothing of the thing is written any more.
    if (a === 'again' || q.signal?.aborted === true) return a;
    if ('failed' in a && REFUSED.has(a.failed)) tx(takeBack);
    else if (!hasKey(one) && ('status' in a || a.failed !== 'no_answer'))
      tx((t) => {
        const now = clock.now();
        noteSent(t, { ...of, now });
        // It gets another address whenever the router likes, and nothing that it is sent there is a secret, or its
        // certificate has said that it is the same thing.
        sayMoved(t, { ...of, now }, () =>
          hasOurs(q) ? true : this.#tell(t, thing, words.hasMoved(nameOf(one))),
        );
      });
    return a;
  }

  #fault(one: One, why: Why): Error {
    const { thing } = one;
    switch (why) {
      case 'no_answer':
        return silent();
      case 'redirect':
      case 'too_large':
      case 'not_http':
        return new ConnectionError('bad_answer');
      case 'router':
        return this.#refused(thing, words.isRouter(nameOf(one)));
      case 'this_mac':
        return this.#refused(thing, words.isThisMac(nameOf(one)));
      case 'ways_unknown':
        return this.#refused(thing, words.routerUnknown(nameOf(one)));
      case 'stranger':
        return this.#refused(thing, words.isStranger(nameOf(one)));
      case 'not_home':
        return this.#refused(thing, words.isElsewhere(nameOf(one)));
    }
  }
  #refused(thing: string, line: string): XinuError {
    this.#o.tx((t) => this.#tell(t, thing, line));
    return new XinuError('house_refused', words.NOT_SENT);
  }
  /** Once in a while, and what could not be said is said the next time. False: the owner has not heard it. */
  #tell(t: Tx, thing: string, line: string): boolean {
    const now = this.#o.clock.elapsed();
    const told = this.#told.get(thing) ?? new Map<string, number>();
    if (now - (told.get(line) ?? -Infinity) < AGAIN_MS) return true;
    if (!this.#o.tell(t, line)) return false;
    this.#told.set(thing, told.set(line, now));
    return true;
  }
}

function request(q: NearQuestion, what: NearAsk, address: string, on: Spot['interface']): Asked {
  const text = q.soap?.body ?? (q.json === undefined ? undefined : JSON.stringify(q.json));
  const said = text === undefined ? null : Buffer.from(text);
  const url = new URL(q.url);
  const headers = Object.entries(q.headers ?? {});
  const asked: Asked = {
    ...{ address, interface: on ?? 'simulated' },
    ...{ method: q.method ?? 'GET', path: `${url.pathname}${url.search}` },
    headers:
      q.soap !== undefined
        ? [
            ['content-type', 'text/xml; charset="utf-8"'],
            ['soapaction', q.soap.action],
          ]
        : said === null
          ? headers
          : [...headers, ['content-type', 'application/json']],
    body: said?.toString('base64') ?? null,
    ...(q.cert === undefined ? {} : { cert: q.cert }),
    ...(what === 'question' ? { ms: QUESTION_MS } : q.soap?.ms === undefined ? {} : { ms: q.soap.ms }),
  };
  needTaken(asked);
  return asked;
}

/** The key begins with the type of its announcement. */
const bareName = (thing: string): string => thing.slice(thing.indexOf(':') + 1);
const nameOf = ({ thing, q }: Pick<One, 'thing' | 'q'>): string => q.soap?.called ?? bareName(thing);
/**
 * Whether a key goes with it that only the address keeps from a stranger. A thing whose certificate is known has to show
 * that one before it gets anything, wherever it stands.
 */
const hasKey = ({ q: { headers = {}, cert } }: Pick<One, 'q'>): boolean =>
  Object.keys(headers).length > 0 && (cert?.pin ?? null) === null;
const hasOurs = ({ soap, isOurs }: NearQuestion): boolean => soap !== undefined || isOurs === true;
/** What the program says of an address to which it has sent nothing. */
const REFUSED: ReadonlySet<Why> = new Set<Why>([
  ...(['ways_unknown', 'router', 'this_mac', 'not_home', 'stranger'] as const),
]);
const silent = (): XinuError => new XinuError('house_no_answer', 'the thing did not answer');
/** The program would drop a line of another form, and whoever asked would wait for nothing. */
function needTaken(q: Asked): void {
  try {
    toNear(JSON.stringify({ ...q, id: 1, op: 'send', by: 1 }));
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
function unless<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const over = (): void => reject(silent());
    if (signal.aborted) over();
    signal.addEventListener('abort', over, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', over));
  });
}
