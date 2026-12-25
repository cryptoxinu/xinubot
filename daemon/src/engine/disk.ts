import { withDeadline } from '../clock.ts';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { putNotice } from './health.ts';
import type { HostProbe } from './types.ts';

const GB = 1024 ** 3;
/** What a backup, a download and a run leave free. */
export const DISK_FLOOR = 5 * GB;
/** Under this not even the owner's question is answered. */
const LAST = 500 * 1024 ** 2;
const SPARE = GB;
const EVERY_MS = 60_000;
/** The owner's question does not wait longer than this for what the host has free. */
const ANSWER_MS = 2000;
/** The load of each core from which on nothing new begins that can wait. */
export const MAX_LOAD = 1.5;

/** `low`: only the owner's own questions are answered. `none`: nothing new starts. */
export type Room = 'enough' | 'low' | 'none';

class Late extends Error {}
type HostSample = Awaited<ReturnType<HostProbe['sample']>>;

/** What the host has free: read before each run and every minute, without a query. */
export class HostRoom {
  readonly #e: Engine;
  #room: Room = 'enough';
  #load = 0;
  #late = false;

  constructor(e: Engine) {
    this.#e = e;
  }

  get room(): Room {
    return this.#room;
  }
  get tooBusy(): boolean {
    return this.#load >= MAX_LOAD;
  }

  /** Before a run. While the last answer is late, what is known stands and no run waits for another. */
  async read(): Promise<void> {
    if (!this.#late) await this.#ask();
  }

  /** Asks now, and again in a minute. A probe that fails changes nothing. */
  async #ask(): Promise<void> {
    const e = this.#e;
    try {
      const sample = (async () => e.probe.sample())();
      this.#take(await withDeadline(e.clock, ANSWER_MS, sample, () => new Late()));
      this.#late = false;
    } catch (error) {
      this.#late = error instanceof Late;
      e.log.error('engine.host_probe', error);
    }
    e.wakes.set('host', e.clock.now() + EVERY_MS, () => {
      void this.#ask().then(() => e.queue.roomChecked());
    });
  }

  #take({ loadPerCore, freeDiskBytes }: HostSample): void {
    this.#load = loadPerCore;
    const before = this.#room;
    const floor = before === 'enough' ? DISK_FLOOR : DISK_FLOOR + SPARE;
    this.#room = freeDiskBytes < LAST ? 'none' : freeDiskBytes < floor ? 'low' : 'enough';
    if (this.#room !== before) this.#tell(before);
  }

  #tell(before: Room): void {
    const e = this.#e;
    try {
      e.store.tx((t) => {
        const state = { enough: 'ok', low: 'degraded', none: 'critical' } as const;
        e.health.report(t, 'disk', state[this.#room], WORDS[this.#room]);
        if (before === 'enough') putNotice(t, { code: 'disk_low', text: WORDS[this.#room] });
      });
    } catch (error) {
      e.log.error('engine.disk', error);
    }
  }
}

const WORDS: Readonly<Record<Room, string>> = {
  enough: 'There is enough room on the disk again.',
  low: 'The disk is nearly full. Xinu Bot answers your questions, but makes no files and opens no web pages.',
  none: 'The disk is full. Xinu Bot starts nothing new until there is room.',
};

/** The one line about the disk in the answer to the owner, written by code (rule 25). */
export function sayLowDisk(t: Tx, threadId: string, runId: string): void {
  t.putMessage({
    ...{ threadId, runId, role: 'system', source: 'system', origin: 'system' },
    blocks: [{ type: 'text', text: WORDS.low }],
  });
}
