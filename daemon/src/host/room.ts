import { join } from 'node:path';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { expireLogs } from '../retention/logs.ts';
import type { BlobStore } from '../store/blobs.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Store } from '../store/index.ts';
import { type FolderId, folderId } from '../store/own-folder.ts';
import { sizeOf } from '../store/size.ts';
import { emptyTemp } from '../store/temp.ts';
import { Living } from './holders.ts';

const HOUR = 3_600_000;
/** On a full disk a log is kept for a day and not for seven. */
const LOG_MS = 24 * HOUR;
/** No job lets what it put aside lie for so long. */
const TEMP_MS = 6 * HOUR;
/** The time of a file and that of a program come from two places, so they may differ by a moment. */
const MOMENT_MS = 2000;
const GB = 1024 ** 3;
const MB = 1024 ** 2;
/** So many are named, and nothing under this size. */
const NAMED = 3;
const LEAST = 100 * MB;

/** What of ours can take much room, by its folders, and what it is for the owner. */
const PARTS: readonly (readonly [string, readonly string[]])[] = [
  ['The Macs of your bots', ['vm']],
  ['Files and pictures from your talks', ['blobs']],
  ['The working files of your bots', ['workspaces', 'work']],
  ['The browser and its downloads', ['profiles', 'browser', 'quarantine']],
  ['Programs of the model providers', ['runtimes']],
  ['The homes of your bots', ['home']],
  ['The version before this one', ['previous']],
  ['Logs', ['logs']],
];

const size = (bytes: number): string =>
  bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;

/** `tmp/` and `logs/` as they were at the start. */
interface Folders {
  temp: FolderId;
  logs: FolderId;
}

/**
 * What makes room when the disk is nearly full (L85b, rule 23). Only what nobody misses goes by itself, and only below the
 * two folders that were there at the start. That a file is old is no proof: what was touched since the oldest living run or
 * program began may be theirs, and stays.
 */
export class HostSpace {
  readonly #dir: DataDir;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;
  readonly #living: Living;
  #folders: Folders | null = null;

  constructor(o: { dir: DataDir; clock: Clock; log: Logger; store: () => Store; blobs: () => BlobStore }) {
    this.#dir = o.dir;
    this.#clock = o.clock;
    this.#log = o.log;
    this.#store = o.store;
    this.#blobs = o.blobs;
    this.#living = new Living(o.clock);
  }

  /** At the start, before any run and any program of ours. Without it nothing is cleared but the pages. */
  begin(): void {
    this.#living.begin();
    this.#folders = { temp: folderId(this.#dir.temp), logs: folderId(join(this.#dir.root, 'logs')) };
  }
  stop(): void {
    this.#living.stop();
  }

  /** Each part by itself, so that one that fails holds up no other. */
  async clear(): Promise<void> {
    const folders = this.#folders;
    for (const part of [
      () => Promise.try(() => this.#forgetPages()),
      async () => {
        if (folders !== null)
          await expireLogs(this.#dir, {
            ...{ log: this.#log, before: this.#unheld(LOG_MS), isByTouch: true, root: folders.logs },
          });
      },
      async () => {
        if (folders !== null)
          await emptyTemp(this.#dir, { log: this.#log, before: this.#unheld(TEMP_MS), root: folders.temp });
      },
    ])
      await part().catch((e: unknown) => this.#log.error('host.room', e));
  }

  /** Whatever was touched last before this is old enough, and older than everybody who could hold it. */
  #unheld(ageMs: number): number {
    const since = this.#store().readTx((r) => this.#living.since(r));
    return Math.min(this.#clock.now() - ageMs, since - MOMENT_MS);
  }

  /** Pages and answers of a search are asked for again. */
  #forgetPages(): void {
    const blobs = this.#blobs();
    this.#store().tx((t) => {
      for (const { blob } of t.prepare('DELETE FROM cache RETURNING blob').all())
        blobs.dropNow(t, String(blob));
    });
  }

  /** What takes the most, for the owner to choose from: a line each, the largest first. */
  async largest(least = LEAST): Promise<string[]> {
    const parts: { name: string; bytes: number }[] = [];
    // One after the other: a disk that is full is slow enough.
    for (const [name, folders] of PARTS) {
      let bytes = 0;
      for (const folder of folders) bytes += await sizeOf(join(this.#dir.root, folder));
      parts.push({ name, bytes });
    }
    return parts
      .filter((p) => p.bytes >= least)
      .toSorted((a, b) => b.bytes - a.bytes)
      .slice(0, NAMED)
      .map((p) => `${p.name}: ${size(p.bytes)}`);
  }
}
