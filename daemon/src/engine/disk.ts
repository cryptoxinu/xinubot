import type { HealthComponent } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { PortMap } from '../host.ts';
import type { Tx } from '../store/index.ts';
import { DiskWatch } from './disk-watch.ts';
import type { Engine } from './engine.ts';
import { putNotice } from './health.ts';
import type { HostSample } from './types.ts';

const GB = 1024 ** 3;
/** What a backup, a download and a run leave free. */
export const DISK_FLOOR = 5 * GB;
/** Under this not even the owner's question is answered. */
const LAST = 500 * 1024 ** 2;
const SPARE = GB;
/** What a large part leaves where the data lies, so that its files alone never make the disk low. */
export const DISK_KEEPS = DISK_FLOOR + SPARE;
const EVERY_MS = 60_000;
/** While there is too little room, what can go is looked for again after so long. */
const CLEARS_AGAIN_MS = 60 * 60_000;
/** While something large is up, others may need its memory at any moment. */
const HURRY_MS = 10_000;
/** The owner's question does not wait longer than this for what the host has free. */
const ANSWER_MS = 2000;
const DAY_MS = 24 * 60 * EVERY_MS;
/** That the disk fills up is said once a week, also by one that was started again. */
const SAID_MS = 7 * DAY_MS;
/** The load of each core from which on nothing new begins that can wait. */
export const MAX_LOAD = 1.5;

/** `low`: only the owner's own questions are answered. `none`: nothing new starts. */
export type Room = 'enough' | 'low' | 'none';

class Late extends XinuError {
  constructor() {
    super('timeout', 'the host got no answer');
  }
}

/** What the host has free: read before each run and every minute, without a query. */
export class HostRoom {
  readonly #e: Engine;
  #room: Room = 'enough';
  #load = 0;
  #late = false;
  /** The worst that the owner has heard of since there was enough. Once for each is enough until there is room again. */
  #told: Room = 'enough';
  /** When was cleared last, and how it stood then. */
  #cleared: { at: number; room: Room } | null = null;
  #isClearing = false;
  readonly #watch = new DiskWatch();
  /** When it is looked again whether the owner has to hear that the disk fills up. */
  #warnsAt = 0;
  /** What took the most room after the last clearing, a line each. */
  #largest: readonly string[] = [];

  constructor(e: Engine) {
    this.#e = e;
  }

  get room(): Room {
    return this.#room;
  }
  /** Read here and not from the event, which cannot be written once the disk is full. */
  health(): HealthComponent[] {
    const early = this.#watch.says;
    if (this.#room === 'enough')
      return early === null ? [] : [{ component: 'disk', state: 'degraded', detail: early }];
    return [{ component: 'disk', state: STATES[this.#room], detail: WORDS[this.#room] }];
  }
  get tooBusy(): boolean {
    return this.#load >= MAX_LOAD;
  }

  /** Before a run. While the last answer is late, what is known stands and no run waits for another. */
  async read(): Promise<void> {
    if (!this.#late) await this.look();
  }

  /** Something large has begun, so the next look comes sooner. */
  hurry(): void {
    this.#again(HURRY_MS);
  }

  #again(ms: number): void {
    const e = this.#e;
    e.wakes.set('host', e.clock.now() + ms, () => {
      void this.look().then(() => e.queue.roomChecked());
    });
  }

  /**
   * Asks now, and again in a minute. Answers what the host said, or null when it did not; that changes nothing.
   */
  async look(): Promise<HostSample | null> {
    const e = this.#e;
    let said: HostSample | null = null;
    try {
      const asked = (async () => e.probe.sample())();
      const sample = await withDeadline(e.clock, ANSWER_MS, asked, () => new Late());
      this.#take(sample);
      said = sample;
      this.#late = false;
    } catch (error) {
      this.#late = error instanceof Late;
      e.pieces.saw(undefined);
      e.log.error('engine.host_probe', error);
    }
    this.#again(e.pieces.any ? HURRY_MS : EVERY_MS);
    return said;
  }

  #take(sample: HostSample): void {
    const { loadPerCore, freeDiskBytes, memory } = sample;
    this.#load = loadPerCore;
    this.#e.pieces.saw(memory);
    this.#e.pieces.sawDisk(sample);
    const before = this.#room;
    const floor = before === 'enough' ? DISK_FLOOR : DISK_KEEPS;
    this.#room = freeDiskBytes < LAST ? 'none' : freeDiskBytes < floor ? 'low' : 'enough';
    if (this.#room !== before) this.#report();
    this.#act();
    const at = this.#e.clock.elapsed();
    this.#watch.saw(sample, at);
    if (this.#room !== 'enough' || this.#watch.says === null || at < this.#warnsAt) return;
    this.#warnsAt = at + DAY_MS;
    void this.#warn(this.#watch.says);
  }

  /** Long before anything stops, with what of ours takes the most. What others hold macOS shows only to its owner. */
  async #warn(says: string): Promise<void> {
    const e = this.#e;
    const now = e.clock.now();
    try {
      if (e.store.readTx((r) => wasSaid(r, now - SAID_MS, now))) return;
      const largest = (await e.h.optional('makesRoom')?.largest()) ?? [];
      const text = [says, ...(largest.length > 0 ? [OURS, ...largest] : []), OTHERS].join('\n');
      e.store.tx((t) => putNotice(t, { code: FILLING, text }));
    } catch (error) {
      e.log.error('engine.disk', error);
    }
  }

  #report(): void {
    const e = this.#e;
    try {
      e.store.tx((t) => e.health.report(t, 'disk', STATES[this.#room], WORDS[this.#room]));
    } catch (error) {
      e.log.error('engine.disk', error);
    }
  }

  /** What can go goes first, and the owner hears of it only when that was not enough: under the last mark too. */
  #act(): void {
    const e = this.#e;
    if (this.#room === 'enough') {
      this.#told = 'enough';
      this.#cleared = null;
      this.#largest = [];
      return;
    }
    // The clearing under way looks once more when it is over, and then says it.
    if (this.#isClearing) return;
    const space = e.h.optional('makesRoom');
    const last = this.#cleared;
    const isDue =
      last === null || isWorse(this.#room, last.room) || e.clock.now() - last.at >= CLEARS_AGAIN_MS;
    if (space !== null && isDue) void this.#clear(space);
    else this.#tell();
  }

  /** Once for each step down. One that could not be written, as the disk is full, is tried again at the next look. */
  #tell(): void {
    const e = this.#e;
    const room = this.#room;
    if (!isWorse(room, this.#told)) return;
    const text = [WORDS[room], ...(this.#largest.length > 0 ? [MOST, ...this.#largest] : [])].join('\n');
    try {
      e.store.tx((t) => putNotice(t, { code: 'disk_low', text }));
      this.#told = room;
    } catch (error) {
      e.log.error('engine.disk', error);
    }
  }

  /** Beside everything else: no run waits for it. */
  async #clear(space: PortMap['makesRoom']): Promise<void> {
    const e = this.#e;
    this.#isClearing = true;
    this.#cleared = { at: e.clock.now(), room: this.#room };
    try {
      await space.clear();
      await this.look();
      this.#largest = this.#room === 'enough' ? [] : await space.largest();
    } catch (error) {
      e.log.error('engine.disk', error);
    } finally {
      this.#isClearing = false;
    }
    if (!e.stopping) this.#tell();
  }
}

const STEPS: readonly Room[] = ['enough', 'low', 'none'];
const isWorse = (a: Room, b: Room): boolean => STEPS.indexOf(a) > STEPS.indexOf(b);
const STATES = { enough: 'ok', low: 'degraded', none: 'critical' } as const;
const WORDS: Readonly<Record<Room, string>> = {
  enough: 'There is enough room on the disk again.',
  low: 'The disk is nearly full. Xinu Bot answers your questions, but makes no files and opens no web pages.',
  none: 'The disk is full. Xinu Bot starts nothing new until there is room.',
};

const FILLING = 'disk_filling';
const OURS = "Of Xinu Bot's own files, these take the most room:";
const OTHERS =
  'What else takes room you see at that Mac, in System Settings under General, Storage. Some of it macOS shows to an administrator only.';
const wasSaid = (r: Pick<Tx, 'prepare'>, since: number, now: number): boolean =>
  r
    .prepare(
      `SELECT 1 FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? AND created_at BETWEEN ? AND ? LIMIT 1`,
    )
    .get([FILLING, since, now]) !== undefined;
const MOST = 'What was not needed any more is gone already. This takes the most room:';

/** The one line about the disk in the answer to the owner, written by code (rule 25). */
export function sayLowDisk(t: Tx, threadId: string, runId: string): void {
  t.putMessage({
    ...{ threadId, runId, role: 'system', source: 'system', origin: 'system' },
    blocks: [{ type: 'text', text: WORDS.low }],
  });
}
