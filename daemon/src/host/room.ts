import { join } from 'node:path';
import type { Clock } from '../clock.ts';
import type { Logger } from '../log.ts';
import { expireLogs } from '../retention/logs.ts';
import type { BlobStore } from '../store/blobs.ts';
import type { DataDir } from '../store/datadir.ts';
import type { Store } from '../store/index.ts';
import { sizeOf } from '../store/size.ts';
import { emptyTemp } from '../store/temp.ts';

const HOUR = 3_600_000;
/** On a full disk a log is kept for a day and not for seven. */
const LOG_MS = 24 * HOUR;
/** No job lets what it put aside lie for so long. */
const TEMP_MS = 6 * HOUR;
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

/** What makes room when the disk is nearly full (L85b, rule 23). Only what nobody misses goes by itself. */
export class HostSpace {
  readonly #dir: DataDir;
  readonly #clock: Clock;
  readonly #log: Logger;
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;

  constructor(o: { dir: DataDir; clock: Clock; log: Logger; store: () => Store; blobs: () => BlobStore }) {
    this.#dir = o.dir;
    this.#clock = o.clock;
    this.#log = o.log;
    this.#store = o.store;
    this.#blobs = o.blobs;
  }

  /** Each part by itself, so that one that fails holds up no other. */
  async clear(): Promise<void> {
    const now = this.#clock.now();
    for (const part of [
      () => Promise.try(() => this.#forgetPages()),
      () => expireLogs(this.#dir, { log: this.#log, before: now - LOG_MS }),
      () => emptyTemp(this.#dir, { log: this.#log, before: now - TEMP_MS }),
    ])
      await part().catch((e: unknown) => this.#log.error('host.room', e));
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
