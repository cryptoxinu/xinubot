import type { Described, HouseEvent } from '@xinu/proto/house';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { HouseClient } from './links.ts';
import type { HostSide, Mark } from './ports.ts';

/** How long the program may take from its start until it has said what it holds. */
const START_MS = 30_000;
const DESCRIBE_MS = 10_000;
const STOP_MS = 5_000;
/** After a program that ended by itself: 1, 2, 4 and up to 60 seconds. */
const AGAIN_MS = 1_000;
const MOST_MS = 60_000;
/** One that ran for this long was well, so the next wait is a short one again. */
const WELL_MS = 60_000;
/** Only then is it said that the house is being reached again (rule 23). */
export const SAID_MS = 5_000;

export type Place = 'here' | 'away' | 'unknown';

export interface KeeperOptions {
  host: HostSide;
  clock: Clock;
  log: () => Logger;
  /** The networks that the owner has called home. */
  marks: () => readonly string[];
  /** Whether something has to be held: a device that is ours. */
  hasDevices: () => boolean;
  /** The program is there and has said what it holds. */
  onUp: (all: Described) => void;
  onEvent: (e: HouseEvent) => void;
  /** What waits for the program is over. `away`: the server is on another network. */
  onDown: (why: 'away' | 'lost') => void;
  /** Something that a screen shows is another now: where the server is, or whether the house is reached. */
  onOther: () => void;
}

/**
 * Keeps `xinu-house` running while there is something for it to do, and at no other time: only in a network that the
 * owner has called home (rule 2), and only while a device is ours or a search is open (rule 1).
 */
export class Keeper {
  readonly #o: KeeperOptions;
  #mark: Mark | null = null;
  #begun = false;
  #client: HouseClient | null = null;
  /** The network in which it was started. */
  #startedIn: string | null = null;
  #upAt = 0;
  #fails = 0;
  #lostAt: number | null = null;
  #lastHere: number | null = null;
  #again: { cancel(): void } | null = null;
  #says: { cancel(): void } | null = null;
  #searchEnd: { at: number; timer: { cancel(): void } } | null = null;
  #holds = 0;
  #turn: Promise<void> = Promise.resolve();

  constructor(o: KeeperOptions) {
    this.#o = o;
  }

  async begin(): Promise<void> {
    if (this.#begun) return;
    this.#o.host.onMark((m) => void this.#moved(m));
    this.#mark = await this.#o.host.mark();
    this.#begun = true;
    if (this.place !== 'here') this.#o.onDown('away');
    // Nobody waits for the program here: what it is asked for waits for it, and the rest is shown without it.
    void this.settle();
  }
  async end(): Promise<void> {
    this.#begun = false;
    this.#searchEnd?.timer.cancel();
    this.#searchEnd = null;
    await this.settle();
  }

  get mark(): string | null {
    return this.#mark?.mark ?? null;
  }
  /** `unknown`: no network was ever called home, or it has not begun and nobody has said yet where this is. */
  get place(): Place {
    const marks = this.#o.marks();
    if (!this.#begun || marks.length === 0) return 'unknown';
    return this.#mark !== null && marks.includes(this.#mark.mark) ? 'here' : 'away';
  }
  /** For an act: only `here` can one be sent. */
  get reach(): 'here' | 'away' | 'lost' {
    if (this.place === 'away') return 'away';
    return this.#client === null ? 'lost' : 'here';
  }
  get isReconnecting(): boolean {
    return this.#lostAt !== null && this.#o.clock.elapsed() - this.#lostAt >= SAID_MS;
  }
  /** When the program was last there. Null when it was not since the start of the daemon. */
  get lastHere(): number | null {
    return this.#lastHere;
  }
  get searchUntil(): number | null {
    return this.#searchEnd?.at ?? null;
  }

  /** Throws unless the server stands in a network that the owner has called home (rule 2). */
  needHome(): void {
    if (this.place !== 'here')
      throw new XinuError('house_not_home', 'the server is in no network that was called home');
  }

  /** The program, for an act: one that is not there yet fails now, and nothing is kept for later. */
  get client(): HouseClient {
    this.needHome();
    if (this.#client === null) throw new XinuError('house_away', 'the program of the house is not running');
    return this.#client;
  }

  /** Has it running for as long as `work` takes, and starts it for that. */
  async using<T>(work: (c: HouseClient) => Promise<T>): Promise<T> {
    this.needHome();
    this.#holds += 1;
    try {
      this.#cancelAgain();
      await this.settle();
      return await work(this.client);
    } finally {
      this.#holds -= 1;
      void this.settle();
    }
  }

  /** Keeps it running for a search. A search that is open already goes on for longer. */
  search(ms: number): number {
    const at = this.#o.clock.now() + ms;
    this.#searchEnd?.timer.cancel();
    const timer = this.#o.clock.setTimer(ms, () => {
      this.#searchEnd = null;
      void this.settle();
    });
    this.#searchEnd = { at, timer };
    return at;
  }

  /** Starts or stops it as things are now. One step at a time, however many ask. */
  settle(): Promise<void> {
    this.#turn = this.#turn
      .then(() => this.#step())
      .catch((e: unknown) => this.#o.log().error('house.keeper', e));
    return this.#turn;
  }

  get #isWanted(): boolean {
    if (!this.#begun || this.place !== 'here') return false;
    return this.#holds > 0 || this.#searchEnd !== null || this.#o.hasDevices();
  }

  async #step(): Promise<void> {
    if (this.#client !== null && (!this.#isWanted || this.#startedIn !== this.mark)) await this.#stop();
    if (this.#client === null && this.#isWanted && this.#again === null) await this.#start();
    if (!this.#isWanted) {
      this.#cancelAgain();
      this.#isBack();
    }
  }

  async #start(): Promise<void> {
    this.#startedIn = this.mark;
    this.#isMissed();
    let client: HouseClient | null = null;
    try {
      await withDeadline(
        this.#o.clock,
        START_MS,
        this.#open((c) => (client = c)),
        late,
      );
      this.#client = client;
      this.#upAt = this.#o.clock.elapsed();
      this.#isBack();
    } catch (e) {
      this.#o.log().error('house.start_failed', e);
      (client as HouseClient | null)?.end();
      await this.#o.host.stop().catch(() => undefined);
      this.#lost();
    }
  }

  async #open(made: (c: HouseClient) => void): Promise<void> {
    const channel = await this.#o.host.start();
    let isReady = (): void => undefined;
    const ready = new Promise<void>((resolve) => (isReady = resolve));
    let fail: (e: Error) => void = () => undefined;
    const ended = new Promise<never>((_, reject) => (fail = reject));
    ended.catch(() => undefined);
    const client: HouseClient = new HouseClient({
      ...{ channel, clock: this.#o.clock, log: this.#o.log() },
      onEvent: (e) => {
        if (e.event === 'ready') isReady();
        else this.#o.onEvent(e);
      },
      onEnd: () => {
        fail(late());
        if (this.#client !== client) return;
        this.#client = null;
        this.#lastHere = this.#o.clock.now();
        this.#o.log().info('house.ended');
        if (this.#o.clock.elapsed() - this.#upAt >= WELL_MS) this.#fails = 0;
        this.#o.onDown('lost');
        this.#lost();
      },
    });
    made(client);
    await Promise.race([ready, ended]);
    this.#o.onUp(await client.ask('describe', {}, DESCRIBE_MS));
  }

  async #stop(): Promise<void> {
    const client = this.#client;
    if (client !== null) this.#lastHere = this.#o.clock.now();
    this.#client = null;
    // It goes to come back, in another home of the owner. Until then nothing here is of now (R-537, point 3).
    if (this.#isWanted) this.#o.onDown('lost');
    // It gets the time to write what it holds. Whatever it does with it, the host ends it then.
    await client?.ask('stop', {}, STOP_MS).catch(() => undefined);
    client?.end();
    await this.#o.host.stop();
  }

  /** From now on something waits for the program, also for one that is only on its way. */
  #isMissed(): void {
    this.#lostAt ??= this.#o.clock.elapsed();
    this.#says ??= this.#o.clock.setTimer(SAID_MS, () => this.#o.onOther());
  }
  #lost(): void {
    this.#isMissed();
    const wait = Math.min(AGAIN_MS * 2 ** this.#fails, MOST_MS);
    this.#fails += 1;
    this.#again?.cancel();
    this.#again = this.#o.clock.setTimer(wait, () => {
      this.#again = null;
      void this.settle();
    });
  }
  #cancelAgain(): void {
    this.#again?.cancel();
    this.#again = null;
  }
  #isBack(): void {
    const wasMissed = this.#lostAt !== null;
    this.#says?.cancel();
    this.#says = null;
    this.#lostAt = null;
    if (wasMissed) this.#o.onOther();
  }

  async #moved(m: Mark | null): Promise<void> {
    if (m?.mark === this.#mark?.mark) return;
    this.#mark = m;
    if (!this.#begun) return;
    this.#fails = 0;
    if (this.place !== 'here') this.#o.onDown('away');
    this.#o.onOther();
    await this.settle();
  }
}

const late = (): XinuError => new XinuError('house_away', 'the program of the house did not start');
