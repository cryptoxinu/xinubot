import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { linesOf } from './lines.ts';
import { type Answer, type Send, fromNear } from './near/wire.ts';
import type { Channel, NearSide } from './ports.ts';

/** As many processes as run at once. Each holds the key of one device. */
export const PLACES = [1, 2, 3, 4] as const;
/** After the last answer. Whoever looks at a screen asks more than once. */
const IDLE_MS = 60_000;
const START_MS = 10_000;
/** The program gives a device ten seconds. */
const ANSWER_MS = 12_000;

export type Asked = Omit<Send, 'id' | 'op'>;
export interface NearsOptions {
  host: NearSide;
  clock: Clock;
  log: () => Logger;
  /** The network in which the server stands. Throws unless the owner has called it home. */
  home: () => string;
}

/** One place with the process in it. It serves one device at one port until it ends. */
interface Taken {
  slot: number;
  device: string;
  port: number;
  /** The network for which it was started. In another one the same address is another thing. */
  mark: string;
  /** How many requests need it now. */
  uses: number;
  since: number;
  idle: { cancel(): void } | null;
  /** Its start is over, well or not. */
  isUp: boolean;
  near: Promise<Near>;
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
  #waiting: (() => void)[] = [];
  #isOver = false;

  constructor(o: NearsOptions) {
    this.#o = o;
  }

  /**
   * Asks the device that was heard at this port, in the network `mark`. Throws when no process could be started, when it did
   * not answer, and when the server stands in another network by now. What the device did stands in the answer.
   */
  async ask(device: string, { port, mark }: { port: number; mark: string }, q: Asked): Promise<Answer> {
    const at = await this.#take(device, port, mark);
    try {
      const near = await at.near;
      this.#needIn(mark);
      return await near.ask(q);
    } catch (e) {
      this.#drop(at);
      throw e;
    } finally {
      this.#release(at);
    }
  }

  /** Its connector is gone, or its key is another one now. */
  async leave(device: string): Promise<void> {
    const all = [...this.#taken.values()].filter((x) => x.device === device);
    for (const x of all) this.#drop(x);
    await Promise.all(all.map((x) => this.#ends.get(x.slot) ?? Promise.resolve()));
  }
  /** The server has left the home. The next request starts anew. */
  async leaveAll(): Promise<void> {
    for (const x of [...this.#taken.values()]) this.#drop(x);
    await Promise.all(this.#ends.values());
  }
  async end(): Promise<void> {
    this.#isOver = true;
    this.#next();
    await this.leaveAll();
  }

  #needIn(mark: string): void {
    if (this.#o.home() !== mark) throw away();
  }
  async #take(device: string, port: number, mark: string): Promise<Taken> {
    for (;;) {
      if (this.#isOver) throw away();
      // Also for one that has waited: the server may have left meanwhile.
      this.#needIn(mark);
      for (const x of [...this.#taken.values()]) if (x.mark !== mark) this.#drop(x);
      const there = [...this.#taken.values()];
      const same = there.find((x) => x.device === device && x.port === port);
      if (same !== undefined) return use(same);
      const slot = PLACES.find((n) => !this.#taken.has(n)) ?? this.#longestIdle(there);
      if (slot !== undefined) return use(this.#start(slot, device, port, mark));
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
  }
  /** Takes the place away from the one that nobody has asked for the longest. */
  #longestIdle(there: readonly Taken[]): number | undefined {
    const [first] = there.filter((x) => x.uses === 0).sort((a, b) => a.since - b.since);
    if (first !== undefined) this.#drop(first);
    return first?.slot;
  }
  #start(slot: number, device: string, port: number, mark: string): Taken {
    const { host, clock, log } = this.#o;
    const before = this.#ends.get(slot) ?? Promise.resolve();
    const near = before.then(async () => {
      // It was given up while the one before it ended.
      if (this.#taken.get(slot) !== at) throw away();
      const started = host.start(slot, port, mark).catch((e: unknown) => {
        log().error('near.start_failed', e);
        throw away();
      });
      const n = new Near(await withDeadline(clock, START_MS, started, away), clock, log());
      n.onEnd(() => this.#drop(at));
      await n.ready;
      // Given up meanwhile, by a host that takes its time to end it.
      if (this.#taken.get(slot) !== at) {
        n.end();
        throw away();
      }
      return n;
    });
    const at: Taken = {
      ...{ slot, device, port, mark, near },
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
    // A start that is under way is given up at once, and what it may still have left behind is ended after it.
    const end = (at.isUp ? Promise.resolve() : host.stop(at.slot))
      .then(() =>
        at.near.then(
          (n) => n.end(),
          () => undefined,
        ),
      )
      .then(() => host.stop(at.slot))
      .catch((e: unknown) => log().error('near.stop_failed', e));
    this.#ends.set(at.slot, end);
    void end.then(() => {
      if (this.#ends.get(at.slot) === end) this.#ends.delete(at.slot);
    });
    this.#next();
  }
  /** All of them look again: which of them has a place now is a matter of the device it asks for. */
  #next(): void {
    const all = this.#waiting;
    this.#waiting = [];
    for (const go of all) go();
  }
}

function use(at: Taken): Taken {
  at.uses += 1;
  at.idle?.cancel();
  at.idle = null;
  return at;
}
const away = (): XinuError => new XinuError('house_away', 'the program for a device at home does not run');

/** `xinud`'s end of the channel to one process. */
class Near {
  readonly ready: Promise<void>;
  readonly #channel: Channel;
  readonly #clock: Clock;
  readonly #waiting = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void }>();
  readonly #over = Promise.withResolvers<never>();
  #next = 1;
  #last: Promise<unknown> = Promise.resolve();
  #hasEnded = false;

  constructor(channel: Channel, clock: Clock, log: Logger) {
    [this.#channel, this.#clock] = [channel, clock];
    this.#over.promise.catch(() => undefined);
    const up = Promise.withResolvers<void>();
    linesOf(channel.stream, (line) => {
      try {
        const m = fromNear(line);
        if ('event' in m) up.resolve();
        else this.#waiting.get(m.id)?.resolve(m);
      } catch (e) {
        log.error('near.bad_answer', e);
      }
    });
    channel.onEnd(() => this.end());
    this.ready = withDeadline(clock, START_MS, Promise.race([up.promise, this.#over.promise]), away);
    this.ready.catch(() => this.end());
  }
  onEnd(fn: () => void): void {
    this.#channel.onEnd(fn);
  }
  /** One after the other, as the program does it. The time of each begins when it is sent. */
  ask(q: Asked): Promise<Answer> {
    const mine = this.#last.then(() => this.#ask(q));
    this.#last = mine.catch(() => undefined);
    return mine;
  }
  async #ask(q: Asked): Promise<Answer> {
    const { stream } = this.#channel;
    if (this.#hasEnded || !stream.writable) throw away();
    const id = this.#next++;
    const answer = new Promise<Answer>((resolve, reject) => this.#waiting.set(id, { resolve, reject }));
    stream.write(`${JSON.stringify({ ...q, id, op: 'send' } satisfies Send)}\n`);
    const late = (): XinuError => new XinuError('house_no_answer', 'the device did not answer in time');
    try {
      return await withDeadline(this.#clock, ANSWER_MS, answer, late);
    } finally {
      this.#waiting.delete(id);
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
