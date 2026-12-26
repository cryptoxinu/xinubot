import { sha256Hex } from '@xinu/proto/signing';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Outcome } from './types.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FAILURES = 3;
const WINDOW_MS = 5 * MINUTE;

export type Allowed = { ok: true } | { ok: false; until: number; reason: string };
export interface CircuitBreaker {
  /** Asked right before a request. After a time of rest it says yes once, until `report` has heard of that one. */
  allow(provider: string, key?: string): Allowed;
  /** The same without taking the one probe. */
  look(provider: string, key?: string): Allowed;
  /** The probe was not sent after all. */
  unused(provider: string): void;
  /** From a status or a typed code, never from a body. */
  report(provider: string, o: Outcome, more?: { retryAfterMs?: number; key?: string }): void;
}

interface Row {
  state: string;
  until: number;
  reason: string;
  since: number;
}
const clamp = (ms: number, least: number, most: number): number => Math.min(most, Math.max(least, ms));
/** Tells a new key from the one that was refused, and nothing else about it. */
const printOf = (key: string | undefined): string => (key === undefined ? '' : sha256Hex(key).slice(0, 8));

/** Rows `search:<name>` and `reader:<name>` of `breakers`: who gets no request now, and until when (rules 13 and 14). */
export class Breaker implements CircuitBreaker {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #refused: (t: Tx, provider: string) => void;
  /** Of each provider the times of failures that are none of the three kinds with a rest of their own. */
  readonly #failed = new Map<string, number[]>();
  readonly #probing = new Set<string>();

  /** `refused` tells the owner that a key does not work, once. */
  constructor(o: { store: () => Store; clock: Clock; refused: (t: Tx, provider: string) => void }) {
    this.#store = o.store;
    this.#clock = o.clock;
    this.#refused = o.refused;
  }

  #row(provider: string): Row | null {
    const r = this.#store().readTx((q) =>
      q.prepare('SELECT state, until, reason, created_at FROM breakers WHERE provider = ?').get([provider]),
    );
    if (r === undefined) return null;
    const { state, until, reason, created_at } = r;
    return {
      ...{ state: String(state), until: Number(until), reason: String(reason) },
      since: Number(created_at),
    };
  }

  look(provider: string, key?: string): Allowed {
    const row = this.#row(provider);
    if (row === null || row.state === 'closed') return { ok: true };
    const [reason = '', print = ''] = row.reason.split(':');
    if (reason === 'auth' && print !== '' && key !== undefined && printOf(key) !== print) return { ok: true };
    const rests = this.#clock.now() < row.until;
    if (!rests && !this.#probing.has(provider)) return { ok: true };
    return { ok: false, until: rests ? row.until : this.#clock.now() + MINUTE, reason };
  }

  allow(provider: string, key?: string): Allowed {
    const answer = this.look(provider, key);
    if (!answer.ok || this.#row(provider) === null) return answer;
    this.#probing.add(provider);
    this.#store().tx((t) =>
      t.prepare("UPDATE breakers SET state = 'half_open' WHERE provider = ?").run([provider]),
    );
    return answer;
  }

  unused(provider: string): void {
    this.#probing.delete(provider);
  }

  report(provider: string, o: Outcome, more: { retryAfterMs?: number; key?: string } = {}): void {
    this.#probing.delete(provider);
    const row = this.#row(provider);
    if (o === 'ok') {
      this.#failed.delete(provider);
      // One that rests has let nobody go since: this answers an older request, and ends no rest that began after it.
      if (row !== null && row.state !== 'open')
        this.#store().tx((t) => t.prepare('DELETE FROM breakers WHERE provider = ?').run([provider]));
      return;
    }
    const wait = this.#rest(provider, o, row, more.retryAfterMs);
    if (wait === null) return;
    const now = this.#clock.now();
    const reason = o === 'auth' ? `auth:${printOf(more.key)}` : o;
    // An answer to an older request can come late, and never shortens the rest.
    if (row !== null && row.state === 'open' && row.until > now + wait) return;
    this.#store().tx((t) => {
      t.prepare(
        `INSERT INTO breakers (provider, state, until, reason, created_at) VALUES (?, 'open', ?, ?, ?)
         ON CONFLICT (provider) DO UPDATE SET state = excluded.state, until = excluded.until,
           reason = excluded.reason, created_at = excluded.created_at`,
      ).run([provider, now + wait, reason, now]);
      if (o === 'auth' && row?.reason !== reason) this.#refused(t, provider);
    });
  }

  /** How long it rests now, or null when it goes on. */
  #rest(provider: string, o: Exclude<Outcome, 'ok'>, row: Row | null, retryAfterMs?: number): number | null {
    if (o === 'payment') return 12 * HOUR;
    if (o === 'auth') return DAY;
    if (o === 'rate_limit') {
      if (retryAfterMs !== undefined) return clamp(retryAfterMs, MINUTE, DAY);
      const before = row?.reason === 'rate_limit' ? row.until - row.since : 0;
      return clamp(2 * before, 15 * MINUTE, 6 * HOUR);
    }
    // A probe that failed, whatever the count says.
    if (row !== null) return WINDOW_MS;
    const now = this.#clock.now();
    const times = [...(this.#failed.get(provider) ?? []).filter((at) => at > now - WINDOW_MS), now];
    this.#failed.set(provider, times);
    if (times.length < FAILURES) return null;
    this.#failed.delete(provider);
    return WINDOW_MS;
  }
}
