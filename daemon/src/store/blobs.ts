import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Labels, Origin } from '@xinu/proto';
import { othersFirst } from '../clock.ts';
import { XinuError, diskError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { addRef, dropRef, putBlobRow } from './blob-rows.ts';
import { type Store, type Tx, openOf } from './index.ts';
import { type Open, fail, requireLabels, requireOrigin, text, whole } from './tx.ts';

export const MAX_BLOB_BYTES = 50 * 1024 * 1024;
export const SWEEP_AGE_MS = 24 * 60 * 60 * 1000;

interface About {
  mediaType: string;
  origin: Origin;
  labels: Labels;
}
export interface BlobStore {
  put(
    data: AsyncIterable<Uint8Array>,
    o: About & { maxBytes: number },
  ): Promise<{ sha256: string; size: number }>;
  /** For bytes that may be kept only if this transaction wins (R-140): on disk under their name after the commit. */
  putIn(t: Tx, data: Uint8Array, o: About): { sha256: string; size: number };
  /** Checks the whole file against its name before the first byte goes out. */
  open(sha256: string): AsyncIterable<Uint8Array>;
  /** The whole of a small file inside a transaction, which cannot wait. Null: it is gone. */
  readNow(sha256: string): Uint8Array | null;
  addRef(t: Tx, sha256: string): void;
  dropRef(t: Tx, sha256: string): void;
  /** The same for content that was purged: when nobody else has the file, it goes with the commit. */
  dropNow(t: Tx, sha256: string): void;
  /** Deletes a file to which nothing refers, without waiting for the sweep. Any other stays. */
  dropUnused(t: Tx, sha256: string): void;
  sweep(olderThanMs: number): Promise<number>;
  erase(t: Tx, goes: (sha256: string) => boolean): void;
  /** A crash between the file and its row, or between the row and the file, leaves a file that no row names. */
  dropOrphans(before?: number): number;
}

const NAME = /^[0-9a-f]{64}$/;
/** An upload under way, and a file whose transaction has not ended. The second names its digest. */
const UPLOAD = /^\.up-/;
const HELD = /^\.in-([0-9a-f]{64})-/;
const CHUNK = 256 * 1024;
/** How many files a sweep looks at before it lets others have their turn. */
const SLICE = 100;

export class FileBlobStore implements BlobStore {
  readonly #dir: string;
  readonly #store: () => Store;
  readonly #clock: Clock;
  /** Files of committed transactions that have no name yet, by digest. The same bytes can wait more than once. */
  readonly #unnamed = new Map<string, Set<string>>();

  constructor(o: { dir: string; store: () => Store; clock: Clock }) {
    this.#dir = o.dir;
    this.#store = o.store;
    this.#clock = o.clock;
  }

  #path(name: string): string {
    return join(this.#dir, name);
  }

  async put(
    data: AsyncIterable<Uint8Array>,
    o: About & { maxBytes: number },
  ): Promise<{ sha256: string; size: number }> {
    requireOrigin(o.origin);
    requireLabels(o.labels);
    const temporary = this.#path(`.up-${randomUUID()}`);
    const hash = createHash('sha256');
    let size = 0;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try {
        for await (const chunk of data) {
          size += chunk.byteLength;
          if (size > o.maxBytes) fail('invalid_argument', `the file is larger than ${o.maxBytes} bytes`);
          hash.update(chunk);
          await file.writeFile(chunk);
        }
        await file.sync();
      } finally {
        await file.close();
      }
      const sha256 = hash.digest('hex');
      // From here to the row without a pause, so that a sweep never sees one without the other.
      this.#settle(temporary, sha256);
      this.#store().tx((t) => putBlobRow(openOf(t), { sha256, size, ...o }));
      return { sha256, size };
    } catch (e) {
      rmSync(temporary, { force: true });
      throw diskError(e);
    }
  }

  putIn(t: Tx, data: Uint8Array, o: About): { sha256: string; size: number } {
    const tx = openOf(t);
    return whole(tx, () => this.#putIn(tx, data, o));
  }

  #putIn(tx: Open, data: Uint8Array, o: About): { sha256: string; size: number } {
    const sha256 = createHash('sha256').update(data).digest('hex');
    const size = data.byteLength;
    this.#finish(sha256);
    putBlobRow(tx, { sha256, size, ...o });
    if (existsSync(this.#path(sha256))) return { sha256, size };
    const temporary = this.#path(`.in-${sha256}-${randomUUID()}`);
    // Set before the first byte: a write that fails half-way ends in a rollback too.
    tx.afterRollback.push(() => rmSync(temporary, { force: true }));
    tx.afterCommit.push(() => {
      this.#unnamed.set(sha256, (this.#unnamed.get(sha256) ?? new Set()).add(temporary));
      this.#nameAll(sha256);
    });
    try {
      const file = openSync(temporary, 'wx', 0o600);
      try {
        for (let at = 0; at < size;) at += writeSync(file, data, at);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      this.#flushFolder();
    } catch (e) {
      throw diskError(e);
    }
    return { sha256, size };
  }

  /** Gives a finished file its name. One that is there already holds the same bytes and stays. */
  #settle(temporary: string, sha256: string): void {
    if (existsSync(this.#path(sha256))) rmSync(temporary, { force: true });
    else renameSync(temporary, this.#path(sha256));
    this.#flushFolder();
  }

  #nameAll(sha256: string): void {
    const waiting = this.#unnamed.get(sha256);
    if (waiting === undefined) return;
    for (const temporary of waiting) {
      this.#settle(temporary, sha256);
      waiting.delete(temporary);
    }
    this.#unnamed.delete(sha256);
  }

  /**
   * Tries again to name a file whose transaction has committed. The commit stands whatever happens here, so a failure
   * says that the file is there and cannot be used yet, not that it is unknown.
   */
  #finish(sha256: string): void {
    try {
      this.#nameAll(sha256);
    } catch (e) {
      const known = diskError(e);
      if (known instanceof XinuError) throw known;
      throw new XinuError(
        'tool_failed',
        'the file is stored but could not be put in its place yet. Try again',
      );
    }
  }

  #flushFolder(): void {
    const folder = openSync(this.#dir, 'r');
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
  }

  async *open(sha256: string): AsyncGenerator<Uint8Array> {
    if (sha256.startsWith('purged:')) fail('not_found', 'the file was purged');
    if (!NAME.test(sha256)) fail('invalid_argument', 'not the name of a file');
    this.#finish(sha256);
    let file;
    try {
      file = await open(this.#path(sha256), 'r');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') fail('not_found', 'no such file');
      throw diskError(e);
    }
    try {
      const hash = createHash('sha256');
      const { size } = await file.stat();
      const read = async (at: number): Promise<Uint8Array> => {
        const { bytesRead, buffer } = await file.read(Buffer.allocUnsafe(CHUNK), 0, CHUNK, at);
        return buffer.subarray(0, bytesRead);
      };
      for (let at = 0; at < size;) {
        const part = await read(at);
        if (part.length === 0) break;
        hash.update(part);
        at += part.length;
      }
      if (hash.digest('hex') !== sha256) fail('tool_failed', `the file ${sha256} is damaged`);
      for (let at = 0; at < size;) {
        const part = await read(at);
        if (part.length === 0) fail('tool_failed', `the file ${sha256} became shorter while it was read`);
        yield part;
        at += part.length;
      }
    } finally {
      await file.close();
    }
  }

  readNow(sha256: string): Uint8Array | null {
    if (!NAME.test(sha256)) return null;
    this.#finish(sha256);
    return existsSync(this.#path(sha256)) ? readFileSync(this.#path(sha256)) : null;
  }

  addRef(t: Tx, sha256: string): void {
    addRef(openOf(t).db, sha256);
  }

  dropRef(t: Tx, sha256: string): void {
    dropRef(openOf(t), sha256);
  }

  dropNow(t: Tx, sha256: string): void {
    dropRef(openOf(t), sha256);
    this.dropUnused(t, sha256);
  }

  dropUnused(t: Tx, sha256: string): void {
    const { db, afterCommit } = openOf(t);
    if (db.prepare('DELETE FROM blobs WHERE sha256 = ? AND refs = 0').run([sha256]).changes === 0) return;
    // A file that a crash leaves here has no row, and the sweep takes it.
    afterCommit.push(() => {
      this.#finish(sha256);
      if (!this.#has(sha256)) rmSync(this.#path(sha256), { force: true });
    });
  }

  /** Deletes files whoever refers to them and whatever their age, also one whose row a crash took alone (L12). */
  erase(t: Tx, goes: (sha256: string) => boolean): void {
    for (const sha256 of this.#unnamed.keys()) if (goes(sha256)) this.#finish(sha256);
    const { db, afterCommit } = openOf(t);
    const names = readdirSync(this.#dir).filter((name) => NAME.test(name) && goes(name));
    // With what is known of them, or the bytes would be there again for these conversations once another one has them.
    for (const table of ['blobs', 'file_records'])
      for (const name of names) db.prepare(`DELETE FROM ${table} WHERE sha256 = ?`).run([name]);
    afterCommit.push(() => names.forEach((name) => rmSync(this.#path(name), { force: true })));
  }

  /**
   * At start, before anything reads or purges: a file whose transaction had committed gets its name, and every other
   * temporary file goes.
   */
  recover(): { kept: number; removed: number } {
    let kept = 0;
    let removed = 0;
    for (const name of readdirSync(this.#dir)) {
      const sha256 = HELD.exec(name)?.[1];
      if (sha256 !== undefined && this.#has(sha256)) {
        this.#settle(this.#path(name), sha256);
        kept += 1;
      } else if (sha256 !== undefined || UPLOAD.test(name)) {
        rmSync(this.#path(name), { recursive: true, force: true });
        removed += 1;
      }
    }
    return { kept, removed };
  }

  #has(sha256: string): boolean {
    return this.#store().readTx(
      (r) => r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([sha256]) !== undefined,
    );
  }

  /**
   * Deletes what nothing refers to and is older than `olderThanMs`; an upload that is not yet used is younger. In slices,
   * so that nobody waits for it.
   */
  async sweep(olderThanMs: number): Promise<number> {
    for (const sha256 of this.#unnamed.keys()) this.#finish(sha256);
    const now = this.#clock.now();
    const before = now - olderThanMs;
    // Of a clock that was ahead: its day begins now, or it would stay until that time has come.
    this.#store().tx((t) => {
      openOf(t)
        .db.prepare(
          `UPDATE blobs SET created_at = min(created_at, ?1), let_go_at = min(let_go_at, ?1)
           WHERE refs = 0 AND (created_at > ?1 OR let_go_at > ?1)`,
        )
        .run([now]);
    });
    let gone = 0;
    for (let last = SLICE; last === SLICE; gone += last) {
      last = this.#sweepRows(before);
      await othersFirst();
    }
    // A crash between the file and its row, or between the row and the file, leaves a file that no row names.
    const names = (await readdir(this.#dir)).filter((name) => NAME.test(name));
    for (let i = 0; i < names.length; i += SLICE) {
      gone += this.#sweepOrphans(names.slice(i, i + SLICE), before);
      await othersFirst();
    }
    return gone;
  }

  #sweepRows(before: number): number {
    return this.#store().tx((t) => {
      const { db, afterCommit } = openOf(t);
      const rows = db
        .prepare(
          `DELETE FROM blobs WHERE refs = 0 AND sha256 IN (
             SELECT sha256 FROM blobs WHERE refs = 0 AND max(created_at, ifnull(let_go_at, 0)) < ? LIMIT ${SLICE}) RETURNING sha256`,
        )
        .all([before]);
      afterCommit.push(() => rows.forEach((r) => rmSync(this.#path(text(r, 'sha256')), { force: true })));
      return rows.length;
    });
  }

  dropOrphans(before = Infinity): number {
    return this.#sweepOrphans(
      readdirSync(this.#dir).filter((name) => NAME.test(name)),
      before,
    );
  }

  /** From the look at the rows to the last deletion without a pause, so that no file gets its row in between. */
  #sweepOrphans(names: readonly string[], before: number): number {
    const orphans = this.#store()
      .readTx((r) =>
        r
          .prepare('SELECT value FROM json_each(?) WHERE value NOT IN (SELECT sha256 FROM blobs)')
          .all([JSON.stringify(names)]),
      )
      .map((r) => this.#path(text(r, 'value')))
      .filter((path) => (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? before) < before);
    for (const path of orphans) rmSync(path);
    return orphans.length;
  }
}
