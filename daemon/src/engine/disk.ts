import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { putNotice } from './health.ts';

const GB = 1024 ** 3;
const FLOOR = 5 * GB;
/** Under this not even the owner's question is answered. */
const LAST = 500 * 1024 ** 2;
const SPARE = GB;
const EVERY_MS = 60_000;
const MAX_LOAD = 1.5;

/** `low`: only the owner's own questions are answered. `none`: nothing new starts. */
export type Room = 'enough' | 'low' | 'none';

/** What the host has free: read before each run and every minute, without a query. */
export class HostRoom {
  readonly #e: Engine;
  #room: Room = 'enough';
  #load = 0;

  constructor(e: Engine) {
    this.#e = e;
  }

  get room(): Room {
    return this.#room;
  }
  get tooBusy(): boolean {
    return this.#load >= MAX_LOAD;
  }

  /** Reads now and then once a minute. A probe that fails changes nothing. */
  async read(): Promise<void> {
    const e = this.#e;
    try {
      const { loadPerCore, freeDiskBytes } = await e.probe.sample();
      this.#load = loadPerCore;
      const before = this.#room;
      const floor = before === 'enough' ? FLOOR : FLOOR + SPARE;
      this.#room = freeDiskBytes < LAST ? 'none' : freeDiskBytes < floor ? 'low' : 'enough';
      if (this.#room !== before) this.#tell(before);
    } catch (error) {
      e.log.error('engine.host_probe', error);
    }
    e.wakes.set('host', e.clock.now() + EVERY_MS, () => {
      void this.read().then(() => e.queue.roomChecked());
    });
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
