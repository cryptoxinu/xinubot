/**
 * The reader side of the Claude-plan runtime: the per-turn event queue that carries the child's frames to the turn's
 * consumer, and the small pure maps from an SDK result or error status to our own `RuntimeEvent` shapes. Split out of
 * `runtime.ts` so that file keeps only the session and step logic (round-B N26); nothing here reads runtime state.
 */
import type { ErrorBody, JsonObject } from '@xinu/proto';
import type { TokenUsage } from '../../models/types.ts';
import type { RuntimeEvent } from '../types.ts';
import type { SdkRateLimitEvent, SdkResultMessage } from './transport.ts';

export type LimitInfo = SdkRateLimitEvent['rate_limit_info'];
export type Terminal = Extract<RuntimeEvent, { type: 'done' | 'waiting' }>;

/**
 * The events of ONE turn. A fresh queue is made for each `send`, so an event is never routed to a past or future turn.
 * `finish()` ends the consumer's loop even when no terminal event arrived (EOF or stop), so a reader is never stranded.
 */
export class EventQueue {
  readonly #items: RuntimeEvent[] = [];
  #wake: (() => void) | null = null;
  #ended = false;
  push(e: RuntimeEvent): void {
    if (this.#ended) return;
    this.#items.push(e);
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }
  finish(): void {
    this.#ended = true;
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }
  async *drain(): AsyncIterable<RuntimeEvent> {
    for (;;) {
      const next = this.#items.shift();
      if (next !== undefined) {
        yield next;
        if (next.type === 'done' || next.type === 'waiting') return;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }
}

export function mapUsage(r: SdkResultMessage): TokenUsage {
  const u = r.usage;
  return {
    input: u?.input_tokens ?? 0,
    cachedRead: u?.cache_read_input_tokens ?? 0,
    cacheWrite: u?.cache_creation_input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    units: {},
  };
}

/** HTTP status of a failed API request to an error code: sign-in (401/403), quota (429), capacity (503/529). */
export function errorCode(status: number | null): ErrorBody['code'] {
  if (status === 401 || status === 403) return 'provider_auth';
  if (status === 429) return 'provider_quota';
  if (status === 503 || status === 529) return 'provider_capacity';
  return 'provider_error';
}

const RETRYABLE = new Set<ErrorBody['code']>(['provider_capacity', 'provider_error']);
export function bodyOf(code: ErrorBody['code'], message: string, details?: JsonObject): ErrorBody {
  const b: ErrorBody = { code, message, retryable: RETRYABLE.has(code) };
  if (details !== undefined) b.details = details;
  return b;
}
/** An error that no later try mends. The run ends with it, where one whose model is away waits and asks again (R-707). */
export const finalBody = (message: string, details?: JsonObject): ErrorBody => ({
  ...bodyOf('provider_error', message, details),
  retryable: false,
});
/** The request itself is at fault: it is refused in the same way however often it is sent. */
export const isBadRequest = (status: number | null): boolean =>
  status !== null && status >= 400 && status < 500 && status !== 408;
/**
 * A turn that ended without a last word, or broke off while it ran, can go well the next time. The other ends are limits of the
 * program's own, such as the most turns that it may take, and asked again it would only reach them once more.
 */
export const brokeOff = (r: SdkResultMessage | null): boolean =>
  r === null || r.subtype === 'error_during_execution';
