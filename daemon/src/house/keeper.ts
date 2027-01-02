import type { Described, HouseEvent } from '@xinu/proto/house';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { HouseClient } from './links.ts';
import type { HostSide, Seen } from './ports.ts';

/** How long the program may take from its start until it has said what it holds. */
const START_MS = 30_000;
const DESCRIBE_MS = 10_000;
const STOP_MS = 5_000;
/** After a program that ended by itself: 1, 2, 4 and up to 60 seconds. */
const AGAIN_MS = 1_000;
const MOST_MS = 60_000;
/** One that ran for this long was well, so the next wait is a short one again. */
const WELL_MS = 60_000;
/** While nobody can say which network this is, and while a program could not be ended: 5, 10 and up to 60 seconds. */
const ASK_MS = 5_000;
/** Only then is it said that the house is being reached again (rule 23). */
export const SAID_MS = 5_000;

export type Place = 'here' | 'away' | 'unknown';

export interface KeeperOptions {
  host: HostSide;
  clock: Clock;
  log: () => Logger;
  /** The networks that the owner has called home. */
  marks: () => readonly string[];
  /** The owner has called one so, though none may count any more. */
  hasHome: () => boolean;
  /** The network that the server is in now, before anything else is told of it. */
  onSeen: (m: Seen) => void;
  /** Whether something has to be held: a device that is ours, or something with one that is not finished. */
  hasDevices: () => boolean;
  /** The program is there and has said what it holds. */
  onUp: (all: Described) => void;
  onEvent: (e: HouseEvent) => void;
  /** What waits for the program is over. `away`: the server is on another network, and that is certain. */
  onDown: (why: 'away' | 'lost') => void;
  /** The network is another one than before, whatever it is. What was heard in the other one counts no more. */
  onMoved: () => void;
  /** Something that a screen shows is another now: where the server is, or whether the house is reached. */
  onOther: () => void;
}

/**
 * Keeps `xinu-house` running while there is something for it to do, and at no other time: only in a network that the
 * owner has called home (rule 2), and only while a device is ours or a search is open (rule 1).
 */
export class Keeper {
  readonly #o: KeeperOptions;
  #mark: Seen = null;
  #changes = 0;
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
  #searchEnd: { cancel(): void } | null = null;
  #holds = 0;
  /** Each start has a number. What an older one than this still says counts for nothing. */
  #number = 0;
  /** Ends the start that is under way. */
  #giveUp: (() => void) | null = null;
  #turn: Promise<void> = Promise.resolve();
  /** How often Xinu Host has told of the network by itself. What it is asked meanwhile is older than that. */
  #news = 0;
  readonly #ask: Repeat;
  /** A program that could not be ended. The next start does not wait for it: Xinu Host lets one run at a time. */
  #isOwed = false;
  /** One that is still on its way has said that it holds more than it said at first. */
  #isAnew = false;
  readonly #stopAgain: Repeat;

  constructor(o: KeeperOptions) {
    this.#o = o;
    this.#ask = new Repeat(o.clock, () => void this.#look());
    this.#stopAgain = new Repeat(o.clock, () => void this.settle());
  }

  async begin(): Promise<void> {
    if (this.#begun) return;
    this.#o.host.onMark((m) => {
      this.#news += 1;
      void this.#moved(m);
    });
    const { host } = this.#o;
    const news = this.#news;
    const seen = await host.mark();
    if (this.#news === news && (seen !== 'unknown' || news === 0)) this.#mark = seen;
    this.#begun = true;
    this.#o.onSeen(this.#mark);
    if (this.place !== 'here') this.#o.onDown(this.isUnsure ? 'lost' : 'away');
    // Nobody waits for the program here: what it is asked for waits for it, and the rest is shown without it.
    void this.settle();
  }
  async end(): Promise<void> {
    this.#begun = false;
    this.#ask.stop();
    this.#leaves();
    this.#searchEnd?.cancel();
    this.#searchEnd = null;
    await this.settle();
  }

  get mark(): string | null {
    return this.#mark === 'unknown' ? null : (this.#mark?.mark ?? null);
  }
  get seen(): Seen {
    return this.#mark;
  }
  /** How often the network was another one. The same one a second time has another number. */
  get changes(): number {
    return this.#changes;
  }
  /** `unknown`: no network was ever called home, or nobody can say yet where this is. */
  get place(): Place {
    if (!this.#begun || this.#mark === 'unknown' || !this.#o.hasHome()) return 'unknown';
    return this.#mark !== null && this.#o.marks().includes(this.#mark.mark) ? 'here' : 'away';
  }
  /** He has a home, and whether the server stands in it is not known yet, as while the Keychain is locked. */
  get isUnsure(): boolean {
    return this.#begun && this.#mark === 'unknown' && this.#o.hasHome();
  }
  /** For an act: only `here` can one be sent. */
  get reach(): 'here' | 'away' | 'lost' | 'unsure' {
    if (this.place === 'away') return 'away';
    if (this.isUnsure) return 'unsure';
    return this.#client === null || this.#startedIn === null ? 'lost' : 'here';
  }
  get isReconnecting(): boolean {
    return this.#lostAt !== null && this.#o.clock.elapsed() - this.#lostAt >= SAID_MS;
  }
  /** When the program was last there. Null when it was not since the start of the daemon. */
  get lastHere(): number | null {
    return this.#lastHere;
  }

  /** Throws unless the server stands in a network that the owner has called home (rule 2). */
  needHome(): void {
    if (this.isUnsure)
      throw new XinuError('house_not_home', 'it is not known yet whether the server is at home');
    if (this.place !== 'here')
      throw new XinuError(
        'house_not_home',
        'the server is in no network that was called home. Only the owner can call one so, in Rooms in the app',
      );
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
    this.#searchEnd?.cancel();
    this.#searchEnd = this.#o.clock.setTimer(ms, () => {
      this.#searchEnd = null;
      void this.settle();
    });
    return at;
  }

  /** Revoking a home ends its searches and looks even if the connection hasn't changed. */
  forgotten(mark: string): void {
    if (this.mark !== mark || this.place === 'here') return;
    this.#changes += 1;
    this.#searchEnd?.cancel();
    this.#searchEnd = null;
    this.#o.onMoved();
    this.#o.onDown('away');
    this.#o.onOther();
    void this.settle();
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
    if (this.isUnsure) this.#ask.start();
    else this.#ask.stop();
    if (this.#client !== null && (!this.#isWanted || this.#startedIn !== this.mark)) await this.#stop();
    else if (this.#client === null && this.#isOwed) await this.#stopHost();
    if (this.#client === null && this.#isWanted && this.#again === null) await this.#start();
    if (!this.#isWanted) {
      this.#cancelAgain();
      this.#isBack();
    }
  }

  async #start(): Promise<void> {
    const { mark } = this;
    if (mark === null) return;
    this.#startedIn = mark;
    this.#isAnew = false;
    this.#isMissed();
    const number = ++this.#number;
    let client: HouseClient | null = null;
    const givenUp = new Promise<never>((_, reject) => (this.#giveUp = () => reject(late())));
    try {
      const open = this.#open(number, mark, (c) => (client = c));
      const all = await withDeadline(this.#o.clock, START_MS, Promise.race([open, givenUp]), late);
      if (this.#number !== number) throw late();
      this.#o.onUp(all);
      this.#client = client;
      this.#upAt = this.#o.clock.elapsed();
      // Xinu Host has ended every one before it.
      this.#isOwed = false;
      this.#stopAgain.stop();
      this.#isBack();
      if (this.#isAnew) void this.again();
    } catch (e) {
      // The network was another one in the meantime: no fault of the program, so the next start does not wait.
      const isOld = this.#number !== number;
      if (isOld) this.#o.log().info('house.start_given_up');
      else this.#o.log().error('house.start_failed', e);
      this.#number += 1;
      (client as HouseClient | null)?.end();
      await this.#stopHost();
      if (!isOld) this.#lost();
    } finally {
      this.#giveUp = null;
    }
  }

  async #open(number: number, mark: string, made: (c: HouseClient) => void): Promise<Described> {
    const channel = await this.#o.host.start(mark);
    if (this.#number !== number) {
      channel.stream.destroy();
      throw late();
    }
    let isReady = (): void => undefined;
    const ready = new Promise<void>((resolve) => (isReady = resolve));
    let fail: (e: Error) => void = () => undefined;
    const ended = new Promise<never>((_, reject) => (fail = reject));
    ended.catch(() => undefined);
    const client: HouseClient = new HouseClient({
      ...{ channel, clock: this.#o.clock, log: this.#o.log() },
      onEvent: (e) => {
        if (e.event === 'ready') isReady();
        else if (this.#number !== number) return;
        else if (e.event === 'anew') void this.again();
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
    return client.ask('describe', {}, DESCRIBE_MS);
  }

  /** Has the program that runs say all that it holds once more. */
  async again(): Promise<void> {
    const [client, number] = [this.#client, this.#number];
    this.#isAnew = client === null;
    if (client === null) return;
    try {
      const all = await client.ask('describe', {}, DESCRIBE_MS);
      if (this.#number === number && this.#client === client) this.#o.onUp(all);
    } catch (e) {
      this.#o.log().error('house.describe_failed', e);
    }
  }

  async #stopHost(): Promise<void> {
    try {
      await this.#o.host.stop();
      this.#isOwed = false;
      this.#stopAgain.stop();
    } catch (e) {
      this.#o.log().error('house.stop_failed', e);
      this.#isOwed = true;
      this.#stopAgain.start();
    }
  }
  async #stop(): Promise<void> {
    const client = this.#client;
    this.#number += 1;
    if (client !== null) this.#lastHere = this.#o.clock.now();
    this.#client = null;
    // It goes to come back, in another home of the owner. Until then nothing here is of now (R-537, point 3).
    if (this.#isWanted) this.#o.onDown('lost');
    // It gets the time to write what it holds. Whatever it does with it, the host ends it then.
    await client?.ask('stop', {}, STOP_MS).catch(() => undefined);
    client?.end();
    await this.#stopHost();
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

  /** Nobody could say yet which network this is. What Xinu Host tells by itself meanwhile is newer than the answer. */
  async #look(): Promise<void> {
    const news = this.#news;
    const seen = await this.#o.host.mark().catch((): Seen => 'unknown');
    if (this.#news === news && this.isUnsure && seen !== 'unknown') await this.#moved(seen);
    else await this.settle();
  }

  /**
   * The program that runs, or is on its way, is of the network before. It says nothing any more and nobody waits for it,
   * also when that network is back before it has ended: Xinu Host has ended it by then.
   */
  #leaves(): void {
    this.#number += 1;
    this.#startedIn = null;
    this.#client?.quiet();
    this.#giveUp?.();
  }
  async #moved(m: Seen): Promise<void> {
    const before = this.#mark;
    this.#mark = m;
    if (nameOf(m) === nameOf(before)) return;
    this.#changes += 1;
    if (!this.#begun) return;
    this.#fails = 0;
    this.#leaves();
    this.#o.onSeen(m);
    this.#o.onMoved();
    if (this.place !== 'here') this.#o.onDown(this.isUnsure ? 'lost' : 'away');
    this.#o.onOther();
    await this.settle();
  }
}

/** Does a thing again after waits that grow, until it is told to stop. */
class Repeat {
  readonly #clock: Clock;
  readonly #fn: () => void;
  #timer: { cancel(): void } | null = null;
  #times = 0;
  constructor(clock: Clock, fn: () => void) {
    this.#clock = clock;
    this.#fn = fn;
  }
  start(): void {
    this.#timer ??= this.#clock.setTimer(Math.min(ASK_MS * 2 ** this.#times, MOST_MS), () => {
      this.#timer = null;
      this.#times += 1;
      this.#fn();
    });
  }
  stop(): void {
    this.#timer?.cancel();
    this.#timer = null;
    this.#times = 0;
  }
}

const nameOf = (m: Seen): string | null => (m === null || m === 'unknown' ? m : m.mark);
const late = (): XinuError => new XinuError('house_away', 'the program of the house did not start');
