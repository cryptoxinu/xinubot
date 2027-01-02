import type { HouseFrame, HouseLookAnswer, HouseLookRequest } from '@xinu/proto';
import type { HouseEvent } from '@xinu/proto/house';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { LookScreen } from '../gateway/ports.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { Keeper } from './keeper.ts';
import { type Via, readPart } from './rows.ts';

/** The most that a look lasts (R-639). */
export const LOOK_MS = 5 * 60_000;
/** A tap is good for so long. */
export const FRESH_MS = 10_000;
/** The app knows the time of the daemon from its pings, so a tap is never far ahead of it. */
const AHEAD_MS = 2_000;
/** The device says every 2 seconds that the view is open. Without that nothing goes out after this. */
export const UNSEEN_MS = 5_000;
/** So often it is looked at whether a look still holds. Each picture asks for itself. */
const CHECK_MS = 1_000;
const ASK_MS = 5_000;
/** Between the end of one still and the next, from a maker that hands out one at a time. */
const STILL_GAP_MS = 700;
/** Such a camera has stopped after this. The last picture would pass for what is there now. */
const STILL_MS = 10_000;
/** How long the id of a request is kept. It has been stale for long by then. */
const USED_MS = 60 * 60_000;

type Over = NonNullable<HouseFrame['over']>;
type LookEvent = Extract<HouseEvent, { event: 'frame' | 'look_end' }>;

interface Look {
  id: string;
  device: string;
  screen: LookScreen;
  lost: () => void;
  part: string;
  rev: number;
  view: string;
  until: number;
  sound: boolean;
  /** Both by `elapsed`. */
  endsAt: number;
  seenUntil: number;
  /** The network in which it began. */
  turn: number;
  n: number;
  timer: { cancel(): void };
  /** The account of the maker that it goes through. Without it the program of the house has the camera. */
  via: Via | undefined;
  stop: AbortController;
}

export interface LooksOptions {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  keeper: () => Pick<Keeper, 'client' | 'changes'>;
  screen: (device: string) => LookScreen | undefined;
  /** What a camera shows now, through the account of its maker. */
  stills: Stills;
}
export interface Stills {
  /** Throws where that account cannot be asked from here now. */
  needsReach(via: Via): void;
  still(via: Via, ms: number, signal: AbortSignal): Promise<Uint8Array>;
}

/**
 * The owner's looks at cameras (R-639). One begins with a tap in an app that is in front, and with nothing else: no tool,
 * no rule and no view of a bot gets here. A bot's own look is one still and goes to no screen (`House.still`). All of it is
 * in memory. What the camera shows passes through and is not kept.
 */
export class Looks {
  readonly #o: LooksOptions;
  readonly #on = new Map<string, Look>();
  /** The requests that were made, and when. */
  readonly #used = new Map<string, number>();
  readonly #begun: number;

  constructor(o: LooksOptions) {
    this.#o = o;
    this.#begun = o.clock.elapsed();
  }

  start(r: Reader, q: HouseLookRequest, device: string): HouseLookAnswer {
    const { clock, keeper } = this.#o;
    const now = clock.elapsed();
    if (this.#wasUsed(q.requestId, now)) return { refused: 'replayed' };
    const age = clock.now() - q.at;
    // What was asked before this daemon began may have been used then.
    if (age > Math.min(FRESH_MS, now - this.#begun) || age < -AHEAD_MS) return { refused: 'stale' };
    const screen = this.#o.screen(device);
    if (screen === undefined || screen.signal.aborted)
      throw new XinuError('house_refused', 'a camera is shown only in an app that is in front');
    if (q.lookScreen !== screen.id) return { refused: 'stale' };
    const { look: camera, via } = readPart(r, q.part) ?? {};
    if (camera?.picture !== true || camera.rev !== q.partRev) return { refused: 'conflict' };
    // Each of the two throws where the server is not at home.
    if (via !== undefined) this.#o.stills.needsReach(via);
    const client = via === undefined ? keeper().client : null;
    const turn = keeper().changes;
    for (const l of [...this.#on.values()])
      if (l.device === device && l.view === q.view) this.#end(l, 'closed');
    const until = clock.now() + LOOK_MS;
    const look: Look = {
      // The app knows it before the answer, and a picture may come first.
      ...{ id: q.requestId, device, part: q.part, rev: q.partRev, view: q.view, until, turn, n: 0 },
      ...{ sound: camera.sound, endsAt: now + LOOK_MS, seenUntil: now + UNSEEN_MS },
      screen,
      lost: () => this.#end(look, 'device'),
      timer: { cancel: () => undefined },
      ...{ via, stop: new AbortController() },
    };
    this.#on.set(look.id, look);
    screen.signal.addEventListener('abort', look.lost, { once: true });
    this.#wait(look);
    if (via !== undefined) void this.#follow(look, via);
    client?.ask('look', asked(look), ASK_MS).catch((e: unknown) => {
      this.#o.log().error('house.look', e);
      this.#end(look, 'camera');
    });
    return { id: look.id, until };
  }

  /** The device says that the view is still open. */
  open(id: string, device: string): void {
    const look = this.#of(id, device);
    if (this.#isOver(look)) throw gone();
    look.seenUntil = this.#o.clock.elapsed() + UNSEEN_MS;
    if (look.via === undefined) this.#tell((c) => c.ask('look', { ...asked(look), again: true }, ASK_MS));
  }
  close(id: string, device: string): void {
    this.#end(this.#of(id, device), 'closed');
  }

  /** One still after the other, as long as the look goes on. */
  async #follow(look: Look, via: Via): Promise<void> {
    const { clock, log, stills } = this.#o;
    const { signal } = look.stop;
    for (let shownAt = clock.elapsed(); !signal.aborted;) {
      try {
        const picture = await stills.still(via, shownAt + STILL_MS - clock.elapsed(), signal);
        if (signal.aborted) return;
        shownAt = clock.elapsed();
        const base64 = Buffer.from(picture.buffer, picture.byteOffset, picture.byteLength).toString('base64');
        this.heard({ event: 'frame', look: look.id, picture: base64 });
      } catch (e) {
        if (signal.aborted) return;
        const isSilent = e instanceof XinuError && e.code === 'house_no_answer';
        if (!isSilent) log().error('house.look', e);
        if (!isSilent || clock.elapsed() - shownAt >= STILL_MS) return this.#end(look, 'camera');
      }
      await new Promise<void>((resolve) => void clock.setTimer(STILL_GAP_MS, resolve));
    }
  }

  /** What the program of the house says of one. */
  heard(e: LookEvent): void {
    const look = this.#on.get(e.look);
    if (look === undefined) return;
    if (e.event === 'look_end') return this.#end(look, e.why, false);
    if (this.#isOver(look)) return;
    const isSound = 'sound' in e;
    if (isSound && !look.sound) return;
    const piece = isSound ? { sound: e.sound } : { picture: e.picture };
    look.screen.show({ look: look.id, n: ++look.n, ...piece });
  }

  /** A switch or a camera is another now. */
  again(): void {
    for (const look of [...this.#on.values()]) this.#isOver(look);
  }
  endAll(why: Over): void {
    for (const look of [...this.#on.values()]) this.#end(look, why);
  }

  #of(id: string, device: string): Look {
    const look = this.#on.get(id);
    if (look?.device !== device) throw gone();
    return look;
  }
  #wasUsed(id: string, now: number): boolean {
    for (const [old, at] of this.#used) {
      if (now - at < USED_MS) break;
      this.#used.delete(old);
    }
    if (this.#used.has(id)) return true;
    this.#used.set(id, now);
    return false;
  }

  /** Ends it when it does not hold any more, whatever has been said of it. */
  #isOver(look: Look): boolean {
    const why = this.#whyOver(look);
    if (why !== null) this.#end(look, why);
    return why !== null;
  }
  #whyOver({ screen, part, rev, endsAt, seenUntil, turn }: Look): Over | null {
    const now = this.#o.clock.elapsed();
    if (now >= endsAt) return 'time';
    if (now >= seenUntil) return 'unseen';
    if (screen.signal.aborted) return 'device';
    if (this.#o.keeper().changes !== turn) return 'away';
    const camera = this.#o.store().readTx((r) => readPart(r, part))?.look;
    return camera?.picture === true && camera.rev === rev ? null : 'changed';
  }
  #wait(look: Look): void {
    look.timer = this.#o.clock.setTimer(CHECK_MS, () => {
      if (!this.#isOver(look)) this.#wait(look);
    });
  }
  /** `isAsked`: the program of the house goes on until it is told. */
  #end(look: Look, over: Over, isAsked = true): void {
    if (!this.#on.delete(look.id)) return;
    look.screen.signal.removeEventListener('abort', look.lost);
    look.timer.cancel();
    look.stop.abort();
    look.screen.show({ look: look.id, n: ++look.n, over });
    if (isAsked && look.via === undefined) this.#tell((c) => c.ask('look_end', { look: look.id }, ASK_MS));
  }
  /** Where nothing is told, the look ends there by itself. */
  #tell(ask: (c: Keeper['client']) => Promise<unknown>): void {
    void Promise.try(() => ask(this.#o.keeper().client)).catch((e: unknown) =>
      this.#o.log().info('house.look_not_told', { error: e instanceof XinuError ? e.code : 'fault' }),
    );
  }
}

const asked = ({ id, part, until, sound }: Look) => ({ look: id, part, until, sound });
const gone = (): XinuError => new XinuError('not_found', 'this look has ended');
