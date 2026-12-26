import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { InsideSigns, SWAP_MOST } from './inside.ts';
import { MOST_FAILURES, type MacLife } from './lifecycle.ts';
import type { MacKeeper, MachineStatus } from './ports.ts';
import { mostMemory, sizeFor } from './size.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** After an end that nobody asked for (R-586, point 7). */
const AGAIN_MS = [10_000, MINUTE, 5 * MINUTE] as const;
/** For so long nothing may have said that memory is short before a guest wakes. */
const CALM_MS = MINUTE;
/** So long may memory be very short before the guest is shut down: a rest gives nothing back by itself. */
const SHORT_ENDS_MS = 5 * MINUTE;
const AIRING_MS = 20 * MINUTE;
const CLEAN_EVERY_MS = 7 * DAY;
const CLEAN_LATE_MS = 14 * DAY;
/** What stays free beside the guest when it is started anew without need. */
const BESIDE = 8 * 1024 ** 3;

/** What the owner signed: `mac:<space>:always_ready`. */
export interface AlwaysReady {
  memoryMb: number;
  /** The hour of the owner's day in which macOS inside does its housekeeping. */
  quietHour: number;
}
export interface ReadyParts {
  clock: Clock;
  log: Logger;
  life: () => MacLife;
  /** What is signed for this space. Null: spare hours. */
  word(space: string): AlwaysReady | null;
  isPaused(): boolean;
  memory(): { level: 'calm' | 'tight' | 'short'; quietMs: number; freeBytes: number | null };
  /** The day and the hour of the owner. */
  localTime(at: number): { day: string; hour: number };
  /** The guest has just become short of memory inside. */
  onShortInside(): void;
}
/** Why it is not there although the owner wants it always ready, in a word for the view and for Health. */
export type ReadyWait = { code: string; why: string } | null;

/**
 * Keeps the one guest always ready (R-586, points 1 to 9): it starts with the bot, rests when nobody needs it, and comes
 * back when it ends by itself. The life of each attempt stays with `MacLife`.
 */
export class MacReady implements MacKeeper {
  readonly #p: ReadyParts;
  readonly inside = new InsideSigns();
  #space: string | null = null;
  #wish: AlwaysReady | null = null;
  /** The size that is kept now: the one of the wish, or the one before while the wish finds no room. */
  #target: number | null = null;
  /** The size that it had before that one, and the size for which it was shut down last. */
  #before: number | null = null;
  #triedFor: number | null = null;
  /** Not now: the owner said Stop, or memory was short for long. */
  #off: 'stopped' | 'short' | null = null;
  #isClosed = false;
  #isAsking = false;
  #tick: { cancel(): void } | null = null;
  #again: { cancel(): void } | null = null;
  #airing: { cancel(): void } | null = null;
  #airedOn: string | null = null;
  /** The ends of the last hour that nobody asked for, and how many followed each other within an hour. */
  #ends: number[] = [];
  #row = 0;
  #shortSince: number | null = null;
  #wait: ReadyWait = null;

  constructor(p: ReadyParts) {
    this.#p = p;
  }

  get memoryMb(): number | null {
    return this.#off === null ? this.#target : null;
  }
  get isShort(): boolean {
    const { level, quietMs } = this.#p.memory();
    return level !== 'calm' && quietMs < CALM_MS;
  }
  /** Null: the owner wants spare hours. */
  get wish(): AlwaysReady | null {
    return this.#wish;
  }
  get waitsFor(): ReadyWait {
    return this.#wait;
  }
  /** The chosen size has no room on this host now, so the guest runs with the one before. */
  get isSmaller(): boolean {
    return this.#wish !== null && this.#target !== null && this.#target < this.#wished(this.#wish);
  }
  /** Its clean restart has been put off for two weeks. */
  get isLate(): boolean {
    const id = this.#p.life().attempt?.id;
    return this.#wish !== null && id !== undefined && this.#p.clock.now() - id >= CLEAN_LATE_MS;
  }

  /** With the daemon, and after each change of the owner's word or of the guest. */
  look(): void {
    if (this.#isClosed) return;
    const space = this.#p.life().facts?.guestSpace ?? null;
    const before = this.#wish;
    this.#space = space;
    this.#wish = space === null ? null : this.#p.word(space);
    const wanted = this.#wish === null ? null : this.#wished(this.#wish);
    if (before?.memoryMb !== this.#wish?.memoryMb) {
      const there = this.#p.life().attempt;
      const running = there === null || there.isGoing ? null : there.memoryMb;
      this.#off = null;
      this.#triedFor = null;
      // One that is there keeps its size until it is shut down for the new one.
      this.#target = wanted === null ? null : (running ?? wanted);
      this.#p.life().modeChanged();
    }
    if (this.#wish === null) return this.#stopTimers();
    this.#everyMinute();
    this.#resize();
    this.#keep();
  }

  close(): void {
    this.#isClosed = true;
    this.#stopTimers();
    this.#p.life().letGo();
  }

  /** The owner's Stop: it stays off until somebody needs it, or the owner goes on. */
  stopped(): void {
    if (this.#wish !== null) this.#off = 'stopped';
    this.inside.forget();
    this.#p.life().letGo();
  }
  /** Somebody wants the guest, so what was off is on again. */
  wanted(): void {
    if (this.#off === 'stopped') this.#off = null;
  }
  /** The owner goes on after a Pause, or has set the guest back at the Mac. */
  goOn(): void {
    this.#ends = [];
    this.#row = 0;
    this.wanted();
    this.look();
  }

  /** What `bigPieces` says to a machine. In spare hours it always goes. */
  async shortage(level: 'calm' | 'tight' | 'short' | 'disk'): Promise<void> {
    const life = this.#p.life();
    if (level !== 'disk' && this.#wish !== null) {
      if (level === 'short') this.#shortSince ??= this.#p.clock.elapsed();
      return life.leave('the memory of this Mac is short', 'rest');
    }
    this.#giveWay();
    await life.leave('other work on this Mac needs the memory or the disk');
  }

  idle(): void {
    if (!this.#resize()) void this.#p.life().rest();
  }

  heard(said: MachineStatus): void {
    if (said.inside !== undefined && this.inside.saw(this.#p.clock.elapsed(), said.inside))
      this.#p.onShortInside();
  }

  ended(isFault: boolean): void {
    this.inside.forget();
    this.#airing?.cancel();
    if (!isFault) return this.#keep();
    const now = this.#p.clock.elapsed();
    const last = this.#ends.at(-1);
    this.#row = last !== undefined && now - last < HOUR ? this.#row + 1 : 1;
    this.#ends = [...this.#ends.filter((at) => now - at < HOUR), now];
    if (this.#ends.length >= MOST_FAILURES) {
      this.#p.life().giveUp();
      this.#p.life().letGo();
      return;
    }
    const ms = AGAIN_MS[Math.min(this.#row, AGAIN_MS.length) - 1] ?? MINUTE;
    this.#p.log.info('desk.again', { ms, row: this.#row });
    this.#again?.cancel();
    this.#again = this.#p.clock.setTimer(ms, () => {
      this.#again = null;
      this.#keep();
    });
  }

  #wished({ memoryMb }: AlwaysReady): number {
    const host = this.#p.life().facts?.hostMemoryMb;
    return (host === undefined ? null : sizeFor(host, memoryMb)?.memoryMb) ?? memoryMb;
  }

  #stopTimers(): void {
    for (const t of [this.#tick, this.#again, this.#airing]) t?.cancel();
    this.#tick = this.#again = this.#airing = null;
    this.#wait = null;
  }

  #everyMinute(): void {
    this.#tick ??= this.#p.clock.setTimer(MINUTE, () => {
      this.#tick = null;
      if (this.#wish === null || this.#isClosed) return;
      this.#everyMinute();
      this.#mind();
      this.#keep();
    });
  }

  /** Starts the guest when it is not there. A refusal is asked again at the next minute. */
  #keep(): void {
    const { life, log } = this.#p;
    const space = this.#space;
    const isWaiting = this.#again !== null || this.#isAsking || this.#off !== null;
    if (this.#isClosed || space === null || this.#target === null || isWaiting) return;
    if (life().attempt !== null || life().state === 'failed' || this.#p.isPaused()) return;
    this.#isAsking = true;
    void life()
      .start(space)
      .then((answer) => {
        this.#isAsking = false;
        this.#wait = answer.ok ? null : { code: answer.code, why: answer.why };
        // While memory is short every size waits. That says nothing about the one that was chosen.
        if (!answer.ok && answer.code === 'host_busy' && !this.isShort) this.#goBack();
      })
      .catch((error: unknown) => {
        this.#isAsking = false;
        log.error('desk.ready', error);
      });
  }

  /** The larger size finds no room, so the guest comes back in the one that it had. */
  #goBack(): void {
    const smaller = this.#before;
    if (smaller === null || this.#target === null || smaller >= this.#target) return;
    this.#p.log.info('desk.no_room_for_size', { memoryMb: this.#target });
    this.#target = smaller;
    this.#before = null;
    this.#keep();
  }
  /** Shuts it down for the size that the owner chose. False: there is nothing to change, or somebody needs it. */
  #resize(isRetry = false): boolean {
    if (this.#wish === null || this.#off !== null) return false;
    const wanted = this.#wished(this.#wish);
    const now = this.#p.life().attempt;
    if (now === null || now.isGoing || now.memoryMb === wanted || !now.isIdle) return false;
    // It has been tried, and there was no room. The quiet hour tries again.
    if (this.#target === now.memoryMb && this.#triedFor === wanted && !isRetry) return false;
    this.#triedFor = wanted;
    this.#before = now.memoryMb;
    this.#target = wanted;
    void this.#p.life().restart();
    return true;
  }
  /** Once a minute: memory that is short for long, and the quiet hour. */
  #mind(): void {
    const { clock } = this.#p;
    const { level } = this.#p.memory();
    if (level !== 'short') this.#shortSince = null;
    else {
      this.#shortSince ??= clock.elapsed();
      if (clock.elapsed() - this.#shortSince >= SHORT_ENDS_MS && this.#off === null) {
        this.#giveWay();
        void this.#p.life().leave('the memory of this Mac has been very short for five minutes');
      }
    }
    if (this.#off === 'short' && level === 'calm') this.#off = null;
    if (this.#off === null && level === 'calm' && !this.#p.isPaused()) this.#quietHour();
  }

  /** Its place goes too. When there is room again it starts like the first time. */
  #giveWay(): void {
    if (this.#wish !== null) this.#off = 'short';
    this.inside.forget();
    this.#p.life().letGo();
  }

  #quietHour(): void {
    const { clock } = this.#p;
    const life = this.#p.life();
    const { day, hour } = this.#p.localTime(clock.now());
    const now = life.attempt;
    if (hour !== this.#wish?.quietHour || this.#airedOn === day || now === null || !now.isIdle) return;
    if (life.state !== 'resting') return;
    if (this.#isClean(now)) {
      this.#airedOn = day;
      if (!this.#resize(true)) void life.restart();
      return;
    }
    this.#airedOn = day;
    void life.air().then((isAwake) => {
      if (this.#isClosed) return;
      if (!isAwake) {
        this.#airedOn = null;
        return;
      }
      this.#airing?.cancel();
      this.#airing = clock.setTimer(AIRING_MS, () => void life.rest());
    });
  }

  /** Whether it is started anew in this quiet hour: once a week, after a day with much swap, or for the size that waits. */
  #isClean(now: { id: number; memoryMb: number }): boolean {
    const { freeBytes } = this.#p.memory();
    if (freeBytes === null || freeBytes < BESIDE) return false;
    if (this.isSmaller) {
      const more = mostMemory({ memoryMb: this.#wished(this.#wish ?? { memoryMb: 0, quietHour: 0 }) });
      if (freeBytes + mostMemory(now) >= more + BESIDE) return true;
    }
    const swap = this.inside.last?.swapBytes ?? 0;
    return this.#p.clock.now() - now.id >= CLEAN_EVERY_MS || swap >= SWAP_MOST;
  }
}
