import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { linesOf } from './lines.ts';
import { type Answer, MOST_LINE, MOST_MS, type Send, fromNear } from './near/wire.ts';
import type { NearChannel, NearSide } from './ports.ts';

/** As many processes as run at once. Each holds the key of one device. */
export const PLACES = [1, 2, 3, 4] as const;
/** After the last answer. Whoever looks at a screen asks more than once. */
const IDLE_MS = 60_000;
/** From the word to start it until it is ready. */
const START_MS = 10_000;
/** The program ends a request by itself. It is given up this much later. */
const LATER_MS = 2_000;

export type Asked = Omit<Send, 'id' | 'op' | 'by'>;
/** The network in which the server stands. `turn` goes up with each change, so the same one a second time is another. */
export interface Home {
  mark: string;
  turn: number;
}
/** `again`: what is known of the device is too old, or its address is one that waits for a yes. Nothing was sent. */
export type Last = 'go' | 'again';
export interface Aim {
  port: number;
  /** In which network the device was heard. */
  home: Home;
  /** The end of the time that whoever asked has, by `elapsed`. */
  until: number;
  /** Who asked wants it no longer. */
  signal?: AbortSignal | undefined;
  /** Asked right before the line is written, in the same breath. After a `go` it is written. */
  last: () => Last;
  /** Before connecting, without recording a key as sent. */
  fresh?: () => Last;
  /** Reads on this very channel, with the same address and end time. */
  checks?: readonly { question: Asked; accept: (answer: Answer) => void | Promise<void> }[];
}
export interface NearsOptions {
  host: NearSide;
  clock: Clock;
  log: () => Logger;
  /** Throws unless the owner has called the network home. */
  home: () => Home;
}

/** One place with the process in it. It serves one device at one port until it ends. */
interface Taken {
  slot: number;
  device: string;
  port: number;
  /** The network for which it was started. In another one the same address is another thing. */
  turn: number;
  /** How many requests need it now. */
  uses: number;
  since: number;
  idle: { cancel(): void } | null;
  /** Its start is over, well or not. */
  isUp: boolean;
  near: Promise<Near>;
}

/** A request that waits for a place. */
interface Waiting {
  device: string;
  /** Its connector is gone, or it is on hold. */
  isLeft: boolean;
  go: () => void;
}

/**
 * Has `xinu-near` started when a device is asked for something, and ended a minute after its last answer (R-631). A device
 * never gets the process of another one: it would find the key of that one there.
 */
export class Nears {
  readonly #o: NearsOptions;
  readonly #taken = new Map<number, Taken>();
  /** The end of what ran in a place. Nothing starts there before it. */
  readonly #ends = new Map<number, Promise<void>>();
  readonly #waiting = new Set<Waiting>();
  #isOver = false;

  constructor(o: NearsOptions) {
    this.#o = o;
  }

  /**
   * Asks the device that was heard at this port, in this network. Throws when no process could be started, when it did not
   * answer, and when the server has stood in another network since. What the device did stands in the answer. What has not
   * gone out when `signal` or the time ends never does.
   */
  async ask(device: string, aim: Aim, q: Asked): Promise<Answer | 'again'> {
    const at = await this.#take(device, aim);
    // Asked right before the line is written, however long the request has waited for its turn.
    const may = (dial = false): Last | 'over' => {
      this.#needIn(aim.home);
      if (this.#isOverFor(aim)) return 'over';
      return dial ? (aim.fresh?.() ?? 'go') : aim.last();
    };
    let answer: Answer | 'again' | 'over';
    try {
      const near = await at.near;
      answer = await near.ask(q, aim.until, may, aim.checks);
      // Of another network by now, it says nothing of a thing in this one.
      this.#needIn(aim.home);
    } catch (e) {
      this.#drop(at);
      throw e;
    } finally {
      this.#release(at);
    }
    if (answer === 'over') throw givenUp();
    return answer;
  }

  /** Its connector is gone, or on hold. Whatever waits for this device is refused, and its process ends. */
  async leave(device: string): Promise<void> {
    for (const w of [...this.#waiting].filter((x) => x.device === device)) {
      w.isLeft = true;
      w.go();
    }
    const all = [...this.#taken.values()].filter((x) => x.device === device);
    for (const x of all) this.#drop(x);
    await Promise.all(all.map((x) => this.#ends.get(x.slot) ?? Promise.resolve()));
  }
  /** The server stands in another network. The next request starts anew. */
  async leaveAll(): Promise<void> {
    for (const x of [...this.#taken.values()]) this.#drop(x);
    await Promise.all(this.#ends.values());
  }
  async end(): Promise<void> {
    this.#isOver = true;
    this.#next();
    await this.leaveAll();
  }

  #needIn({ turn }: Home): void {
    if (this.#o.home().turn !== turn) throw away();
  }
  #isOverFor = ({ signal, until }: Aim): boolean =>
    signal?.aborted === true || this.#o.clock.elapsed() >= until;
  async #take(device: string, aim: Aim): Promise<Taken> {
    const { port, home, signal } = aim;
    const me: Waiting = { device, isLeft: false, go: () => undefined };
    for (;;) {
      if (this.#isOver || me.isLeft) throw away();
      if (this.#isOverFor(aim)) throw givenUp();
      // Also for one that has waited: the server may have left meanwhile.
      this.#needIn(home);
      for (const x of [...this.#taken.values()]) if (x.turn !== home.turn) this.#drop(x);
      const there = [...this.#taken.values()];
      const same = there.find((x) => x.device === device && x.port === port);
      if (same !== undefined) return use(same);
      const slot = PLACES.find((n) => !this.#taken.has(n)) ?? this.#longestIdle(there);
      if (slot !== undefined) return use(this.#start(slot, device, port, home));
      await this.#turn(me, signal);
    }
  }
  /** Until a place may be free, or nobody wants one any more. */
  #turn(me: Waiting, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
      const go = (): void => {
        this.#waiting.delete(me);
        signal?.removeEventListener('abort', go);
        resolve();
      };
      me.go = go;
      this.#waiting.add(me);
      signal?.addEventListener('abort', go, { once: true });
    });
  }
  /** Takes the place away from the one that nobody has asked for the longest. */
  #longestIdle(there: readonly Taken[]): number | undefined {
    const [first] = there.filter((x) => x.uses === 0).sort((a, b) => a.since - b.since);
    if (first !== undefined) this.#drop(first);
    return first?.slot;
  }
  #start(slot: number, device: string, port: number, { mark, turn }: Home): Taken {
    const { host, clock, log } = this.#o;
    const before = this.#ends.get(slot) ?? Promise.resolve();
    // It may be given up while the one before it ends, and by a host that takes its time to end it.
    const needOurs = (): void => {
      if (this.#taken.get(slot) !== at) throw away();
    };
    let made: Near | null = null;
    const up = async (): Promise<Near> => {
      const channel = await host.start(slot, port, mark).catch((e: unknown) => {
        log().error('near.start_failed', e);
        throw away();
      });
      made = new Near(channel, clock, log());
      made.onEnd(() => this.#drop(at));
      needOurs();
      await made.ready;
      needOurs();
      return made;
    };
    const near = before.then(async () => {
      needOurs();
      const all = up();
      try {
        // One time for all of it: a host that is slow leaves the program less.
        return await withDeadline(clock, START_MS, all, away);
      } catch (e) {
        // Also of one that comes only now.
        const end = (): void => made?.end();
        all.then(end, end);
        end();
        throw e;
      }
    });
    const at: Taken = {
      ...{ slot, device, port, turn, near },
      ...{ uses: 0, since: clock.elapsed(), idle: null, isUp: false },
    };
    // It may be dropped before anybody waits for it, so nobody else may hear of it.
    const isUp = (): void => void (at.isUp = true);
    near.then(isUp, isUp);
    this.#taken.set(slot, at);
    return at;
  }

  #release(at: Taken): void {
    at.uses -= 1;
    at.since = this.#o.clock.elapsed();
    if (at.uses === 0 && this.#taken.get(at.slot) === at)
      at.idle = this.#o.clock.setTimer(IDLE_MS, () => this.#drop(at));
    this.#next();
  }
  /** Ends its process. Whoever still waits for an answer of it hears that now. */
  #drop(at: Taken): void {
    if (this.#taken.get(at.slot) !== at) return;
    this.#taken.delete(at.slot);
    at.idle?.cancel();
    const { host, log } = this.#o;
    const stop = (): Promise<void> =>
      host.stop(at.slot).catch((e: unknown) => log().error('near.stop_failed', e));
    // A start that is under way is given up at once, and what it may still have left behind is ended after it, also when
    // the first word to end it did not arrive.
    const end = (at.isUp ? Promise.resolve() : stop())
      .then(() =>
        at.near.then(
          (n) => n.end(),
          () => undefined,
        ),
      )
      .then(stop);
    this.#ends.set(at.slot, end);
    void end.then(() => {
      if (this.#ends.get(at.slot) === end) this.#ends.delete(at.slot);
    });
    this.#next();
  }
  /** All of them look again: which of them has a place now is a matter of the device it asks for. */
  #next(): void {
    for (const w of [...this.#waiting]) w.go();
  }
}

function use(at: Taken): Taken {
  at.uses += 1;
  at.idle?.cancel();
  at.idle = null;
  return at;
}
const away = (): XinuError => new XinuError('house_away', 'the program for a device at home does not run');
/** Nothing of it has gone out. */
export const givenUp = (): XinuError =>
  new XinuError('house_no_answer', 'the request was given up before it was sent');

/** `xinud`'s end of the channel to one process. */
class Near {
  readonly ready: Promise<void>;
  readonly #channel: NearChannel;
  readonly #clock: Clock;
  readonly #waiting = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void }>();
  readonly #over = Promise.withResolvers<never>();
  #next = 1;
  #last: Promise<unknown> = Promise.resolve();
  #hasEnded = false;

  constructor(channel: NearChannel, clock: Clock, log: Logger) {
    [this.#channel, this.#clock] = [channel, clock];
    this.#over.promise.catch(() => undefined);
    const up = Promise.withResolvers<void>();
    const read = (line: string): void => {
      try {
        const m = fromNear(line);
        if ('event' in m) up.resolve();
        else this.#waiting.get(m.id)?.resolve(m);
      } catch (e) {
        // It is no program of ours any more, or one with a fault. Whoever waits hears it now.
        log.error('near.bad_answer', e);
        this.end();
      }
    };
    const over = (): void => {
      log.info('near.line_too_long');
      this.end();
    };
    linesOf(channel.stream, read, { most: MOST_LINE, over });
    channel.onEnd(() => this.end());
    this.ready = Promise.race([up.promise, this.#over.promise]);
    this.ready.catch(() => undefined);
  }
  /** Whoever ends it: the program itself, or this side. */
  onEnd(fn: () => void): void {
    this.#over.promise.catch(fn);
  }
  /**
   * One after the other, as the program does it. The time of each begins when it is sent, and is over at `until` at the
   * latest. What `may` says right before that comes back when it is no `go`, and nothing was sent.
   */
  ask(
    q: Asked,
    until: number,
    may: (dial?: boolean) => Last | 'over',
    checks: Aim['checks'] = [],
  ): Promise<Answer | 'again' | 'over'> {
    const mine = this.#last.then(async () => {
      // Queueing a read behind this write would wait on ourselves. Every line still passes may() separately.
      for (const check of checks) {
        const answer = await this.#ask(check.question, until, may);
        if (typeof answer === 'string') return answer;
        await check.accept(answer);
      }
      return this.#ask(q, until, may);
    });
    this.#last = mine.catch(() => undefined);
    return mine;
  }
  async #ask(
    q: Asked,
    until: number,
    may: (dial?: boolean) => Last | 'over',
  ): Promise<Answer | 'again' | 'over'> {
    const { stream } = this.#channel;
    if (this.#hasEnded || !stream.writable) throw away();
    const id = this.#next++;
    const { connect, finish } = this.#channel;
    const gate = may(true);
    if (gate !== 'go') return gate;
    const budget = Math.min(q.ms ?? MOST_MS, until - this.#clock.elapsed());
    const by = Math.floor(this.#clock.now() + budget);
    if (connect !== undefined) {
      const state = await connect({ id, address: q.address, interface: q.interface, by });
      if (state !== 'connected') return { id, failed: state };
    }
    try {
      if (this.#hasEnded || !stream.writable) throw away();
      const ms = Math.min(budget, by - this.#clock.now(), until - this.#clock.elapsed());
      if (ms <= 0) return { id, failed: 'no_answer' };
      // Only now may the address count as one that has the key.
      const said = may();
      if (said !== 'go') return said;
      const answer = new Promise<Answer>((resolve, reject) => this.#waiting.set(id, { resolve, reject }));
      stream.write(`${JSON.stringify({ ...q, ms, by, id, op: 'send' } satisfies Send)}\n`);
      const late = (): XinuError => new XinuError('house_no_answer', 'the device did not answer in time');
      try {
        return await withDeadline(this.#clock, ms + LATER_MS, answer, late);
      } finally {
        this.#waiting.delete(id);
      }
    } finally {
      await finish?.(id);
    }
  }
  end(): void {
    if (this.#hasEnded) return;
    this.#hasEnded = true;
    this.#over.reject(away());
    for (const { reject } of this.#waiting.values()) reject(away());
    this.#waiting.clear();
    this.#channel.stream.destroy();
  }
}
