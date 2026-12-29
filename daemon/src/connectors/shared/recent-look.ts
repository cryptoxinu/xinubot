import type { JsonObject } from '@xinu/proto';
import { withDeadline } from '../../clock.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';

const WINDOW_MS = 90 * 24 * 60 * 60_000;
const LOOK_MS = 3500;
export const KEPT_MS = 3 * 60_000;
class Enough extends Error {}

/** One allowance across all recipients. Stop in-flight requests as well as the next page. */
export class RecentLook implements Credentials {
  readonly #source: Credentials;
  readonly #clock: Clock;
  readonly #stop = new AbortController();
  readonly signal: AbortSignal;
  readonly since: number;
  #left: number;
  hasNewest = false;

  constructor(c: Credentials, clock: Clock, requests: number) {
    this.#source = c;
    this.#clock = clock;
    this.#left = requests;
    this.since = clock.now() - WINDOW_MS;
    this.signal = c.signal === undefined ? this.#stop.signal : AbortSignal.any([c.signal, this.#stop.signal]);
  }

  take(): void {
    if (this.#left <= 0 || this.#stop.signal.aborted) throw new Enough();
    this.#left -= 1;
  }
  token(): Promise<string> {
    // The HTTP readers ask once per request. IMAP counts commands on its socket instead.
    this.take();
    return this.#source.token();
  }
  claims(): JsonObject | null {
    return this.#source.claims();
  }
  entry(name: string): string | undefined {
    return this.#source.entry(name);
  }

  /** The caller keeps each page as it comes. A refusal on the newest part still matters. */
  async read(work: () => Promise<void>): Promise<void> {
    try {
      await withDeadline(this.#clock, LOOK_MS, work(), () => new Enough());
    } catch (e) {
      if (this.#source.signal?.aborted === true) throw e;
      if (e instanceof Enough) return;
      if (
        this.hasNewest &&
        e instanceof XinuError &&
        ['provider_error', 'timeout', 'tool_failed', 'not_found'].includes(e.code)
      )
        return;
      throw e;
    } finally {
      this.#stop.abort();
    }
  }
}

/** Only masked results. Check the newest page again before using the rest. */
export class Readings<T> {
  readonly #kept = new Map<string, { at: number; stamp: string; value: T }>();
  get(key: string, stamp: string, now: number): T | undefined {
    for (const [k, v] of this.#kept) if (now - v.at >= KEPT_MS) this.#kept.delete(k);
    const hit = this.#kept.get(key);
    return hit?.stamp === stamp ? hit.value : undefined;
  }
  /** An answer changes the reading without making it younger. */
  change(key: string, before: string, stamp: string, now: number, update: (value: T) => T): T | undefined {
    const value = this.get(key, before, now);
    const hit = this.#kept.get(key);
    if (value === undefined || hit === undefined) return undefined;
    const next = update(value);
    this.#kept.set(key, { at: hit.at, stamp, value: next });
    return next;
  }
  put(key: string, stamp: string, at: number, value: T): void {
    const first = this.#kept.keys().next().value;
    if (this.#kept.size >= 32 && first !== undefined) this.#kept.delete(first);
    this.#kept.set(key, { at, stamp, value });
  }
}
