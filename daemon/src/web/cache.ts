import type { JsonObject, Labels } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Audience } from '../engine/automation-visibility.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { jsonBlob, readJson } from '../tools/stored.ts';

const MINUTE = 60_000;
export const NEWS_MS = 15 * MINUTE;
export const DAY_MS = 24 * 60 * MINUTE;
export const GONE_MS = 10 * MINUTE;
const MOST_BYTES = 500 * 1000 ** 2;

/**
 * `privateTo`: for whom it was read: one device, or empty for the whole space. It is a part of the key, so what was read for
 * one is never found for another. Null: it says nothing of anybody, as that a site wants rest.
 */
export type CacheKey = { kind: 'search' | 'fetch'; space: string; privateTo: string | null } & JsonObject;
/** Whose copy somebody may ask for and leave behind. Null: nobody can say for whom they read, so they have none. */
export const whose = (a: Audience): string | null => (a === 'space' ? '' : a === 'nobody' ? null : a.device);
export interface Kept<T> {
  value: T;
  labels: Labels;
  fetchedAt: number;
}
/** What to keep of an answer. `ttl` 0: nothing, and what was kept before it goes, for it is older. */
export interface Fresh<T> {
  value: T;
  labels: Labels;
  ttl: number;
}

/** Answers of searches and pages, each for the space and the audience that asked for it (rules 15 and 16). */
export class WebCache {
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;
  readonly #clock: Clock;
  readonly #mostBytes: number;
  readonly #inFlight = new Map<string, { work: Promise<unknown>; stop: AbortController; waiting: number }>();

  constructor(o: { store: () => Store; blobs: () => BlobStore; clock: Clock; mostBytes?: number }) {
    this.#store = o.store;
    this.#blobs = o.blobs;
    this.#clock = o.clock;
    this.#mostBytes = o.mostBytes ?? MOST_BYTES;
  }

  static key(k: CacheKey): string {
    return sha256Hex(canonicalJson({ v: 1, ...k }));
  }

  /** `maxAge`: how old it may be at most, in milliseconds, when that is less than it lives. */
  async get<T>(k: CacheKey, maxAge = Infinity): Promise<Kept<T> | null> {
    const row = this.#store().readTx((r) =>
      r.prepare('SELECT blob, labels, fetched_at, ttl FROM cache WHERE key = ?').get([WebCache.key(k)]),
    );
    if (row === undefined) return null;
    const fetchedAt = Number(row['fetched_at']);
    const age = this.#clock.now() - fetchedAt;
    if (age < 0 || age >= Number(row['ttl']) || age > maxAge) return null;
    try {
      const value = await readJson<T>(this.#blobs(), String(row['blob']));
      return { value, labels: JSON.parse(String(row['labels'])) as Labels, fetchedAt };
    } catch {
      return null; // dropped meanwhile, or damaged: it is asked for again
    }
  }

  /** A row that holds bytes and no value, as long as it lives. */
  bytesOf(k: CacheKey): { sha256: string; size: number } | null {
    const now = this.#clock.now();
    const row = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT b.sha256, b.size FROM cache c JOIN blobs b ON b.sha256 = c.blob
           WHERE c.key = ? AND c.fetched_at <= ? AND c.fetched_at + c.ttl > ?`,
        )
        .get([WebCache.key(k), now, now]),
    );
    return row === undefined ? null : { sha256: String(row['sha256']), size: Number(row['size']) };
  }

  put<T>(k: CacheKey, { value, labels, ttl }: Fresh<T>): void {
    if (ttl <= 0) return this.forget(k);
    const blob = jsonBlob(this.#blobs(), value, { origin: 'untrusted', labels });
    this.#keep(k, { labels, ttl }, (t) => {
      blob.put(t);
      return blob.sha256;
    });
  }

  putBytes(
    k: CacheKey,
    data: Uint8Array,
    { mediaType, labels, ttl }: Omit<Fresh<never>, 'value'> & { mediaType: string },
  ): void {
    if (ttl <= 0) return this.forget(k);
    this.#keep(k, { labels, ttl }, (t) => {
      const { sha256 } = this.#blobs().putIn(t, data, { mediaType, origin: 'untrusted', labels });
      this.#blobs().addRef(t, sha256);
      return sha256;
    });
  }

  /** `blob` stores what is kept, with one reference, and gives its name. */
  #keep(k: CacheKey, { labels, ttl }: Omit<Fresh<never>, 'value'>, blob: (t: Tx) => string): void {
    const now = this.#clock.now();
    const key = WebCache.key(k);
    this.#store().tx((t) => {
      this.#drop(t, 'key = ?', [key]);
      const sha256 = blob(t);
      t.prepare(
        `INSERT INTO cache (key, space, kind, private_to, blob, labels, fetched_at, ttl, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([key, k.space, k.kind, k.privateTo, sha256, JSON.stringify(labels), now, ttl, now]);
    });
  }

  /** Without what has lived its time, and without the oldest when there is too much. A system job calls it. */
  prune(): void {
    this.#store().tx((t) => {
      this.#drop(t, 'fetched_at + ttl <= ? OR fetched_at > ?', [this.#clock.now(), this.#clock.now()]);
      this.#drop(
        t,
        `key IN (SELECT key FROM (SELECT c.key, sum(b.size) OVER (ORDER BY c.fetched_at DESC, c.key) AS total
                   FROM cache c JOIN blobs b ON b.sha256 = c.blob) WHERE total > ?)`,
        [this.#mostBytes],
      );
    });
  }

  forget(k: CacheKey): void {
    this.#store().tx((t) => this.#drop(t, 'key = ?', [WebCache.key(k)]));
  }
  #drop(t: Tx, where: string, values: (string | number)[]): void {
    const gone = t.prepare(`DELETE FROM cache WHERE ${where} RETURNING blob`).all(values);
    for (const row of gone) this.#blobs().dropRef(t, String(row['blob']));
  }

  /**
   * One call for all that ask for the same at the same time. It goes on as long as one of them waits, so that the end of
   * one run does not take the answer of another.
   */
  async shared<T>(k: CacheKey, signal: AbortSignal, work: (s: AbortSignal) => Promise<T>): Promise<T> {
    const key = WebCache.key(k);
    let entry = this.#inFlight.get(key);
    if (entry === undefined) {
      const stop = new AbortController();
      const made = {
        stop,
        waiting: 0,
        work: work(stop.signal).finally(() => {
          if (this.#inFlight.get(key) === made) this.#inFlight.delete(key);
        }),
      };
      entry = made;
      this.#inFlight.set(key, entry);
    }
    const mine = entry;
    mine.waiting += 1;
    const { promise, reject } = Promise.withResolvers<never>();
    const left = (): void => reject(signal.reason as Error);
    if (signal.aborted) left();
    signal.addEventListener('abort', left, { once: true });
    try {
      return (await Promise.race([mine.work, promise])) as T;
    } finally {
      signal.removeEventListener('abort', left);
      mine.waiting -= 1;
      if (mine.waiting === 0) {
        if (this.#inFlight.get(key) === mine) this.#inFlight.delete(key);
        mine.work.catch(() => undefined);
        mine.stop.abort();
      }
    }
  }
}
