import type { Socket } from 'node:net';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { ownLine } from '../web/egress/own-line.ts';
import type { HttpFailure } from './errors.ts';
import { askOn, openSocket } from './local-socket.ts';
import { isLoopback } from './profiles.ts';
import type { QuotaSeen } from './types.ts';

export const FIRST_BYTE_MS = 120_000;
export const QUIET_MS = 60_000;
const ERROR_BODY_BYTES = 64 * 1024;
const NEVER_ARRIVED = new Set([
  ...['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'],
  ...['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_HAS_EXPIRED'],
  ...['ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
]);

/** The connection itself failed, and no time ran out. */
const BROKEN = new Set([
  ...['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET'],
]);

/** What a failed connection says about itself, wherever `fetch` has put it. */
function brokenOff(e: unknown): { code: string; during: unknown } | null {
  for (let at = e, depth = 0; at instanceof Error && depth < 5; at = at.cause, depth++) {
    const { code, syscall } = at as { code?: unknown; syscall?: unknown };
    if (typeof code === 'string') return { code, during: syscall };
    if (at instanceof AggregateError) return brokenOff(at.errors[0]);
  }
  return null;
}
export const connectionCode = (e: unknown): string | null => brokenOff(e)?.code ?? null;

/** The system gives up in vain on an address with the code it also has for an answer that stays away. */
function neverArrived(e: unknown): boolean {
  const { code, during } = brokenOff(e) ?? { code: '', during: null };
  return NEVER_ARRIVED.has(code) || (code === 'ETIMEDOUT' && during === 'connect');
}

/**
 * The connection to a model on this Mac, before anything is sent on it. Null for a model elsewhere, and for `https`:
 * `fetch` asks those.
 */
export async function lineTo(
  model: { baseUrl: string; socket?: string },
  signal: AbortSignal,
): Promise<Socket | null> {
  if (model.socket !== undefined) return openSocket(model.socket, signal);
  const { protocol, hostname, port } = new URL(model.baseUrl);
  if (protocol !== 'http:' || !isLoopback(model.baseUrl)) return null;
  return ownLine(hostname.replace(/^\[|\]$/g, ''), Number(port || 80), signal);
}

function durationMs(text: string): number | null {
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)];
  if (parts.length === 0 || parts.map((p) => p[0]).join('') !== text) return null;
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  return parts.reduce((sum, p) => sum + Number(p[1]) * unit[p[2] as keyof typeof unit], 0);
}

/** ISO time, or a Unix timestamp in seconds or milliseconds. */
export function resetTime(value: unknown): number {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  if (/^\d{10}$/.test(text)) return Number(text) * 1000;
  if (/^\d{13}$/.test(text)) return Number(text);
  return /^\d{4}-\d\d-\d\dT/.test(text) ? Date.parse(text) : NaN;
}

/** What the headers say about the limits of this key. Null when they say nothing. */
export function quotaIn(h: Headers, now: number): QuotaSeen | null {
  const seen: QuotaSeen = { seenAt: now };
  const pick = (field: 'requests' | 'tokens' | 'inputTokens' | 'outputTokens', kind: string): void => {
    const forms = [
      `anthropic-ratelimit-${kind}-`,
      `x-ratelimit-${kind}-`,
      ...(kind === 'requests' ? ['x-ratelimit-'] : []),
    ];
    const prefix = forms.find((s) => h.has(`${s}remaining`));
    const get = (part: string): string =>
      h.get(prefix === undefined ? `x-ratelimit-${part}-${kind}` : prefix + part) ?? '';
    const left = get('remaining');
    if (!/^\d+$/.test(left) || !Number.isSafeInteger(Number(left))) return;
    const of = get('limit');
    const total = /^[1-9]\d*$/.test(of) && Number.isSafeInteger(Number(of)) ? Number(of) : null;
    if (total !== null && Number(left) > total) return;
    const reset = get('reset');
    const wait = reset.length <= 64 ? durationMs(reset) : null;
    const at = wait !== null ? now + Math.ceil(wait) : resetTime(reset);
    seen[field] = {
      left: Number(left),
      ...(total === null ? {} : { of: total }),
      ...(Number.isSafeInteger(at) && at <= 8.64e15 ? { resetsAt: at } : { snapshot: true }),
    };
  };
  pick('requests', 'requests');
  pick('tokens', 'tokens');
  pick('inputTokens', 'input-tokens');
  pick('outputTokens', 'output-tokens');
  return Object.keys(seen).length === 1 ? null : seen;
}

interface TransportOptions {
  clock: Clock;
  baseUrl: string;
  /** The model answers at this socket and at no address. */
  socket?: string;
  signal: AbortSignal;
  /** Runs with the size of the request before it leaves; when it throws, nothing leaves. */
  gate: (requestBytes: number) => Promise<void>;
  /** The last look, in the very step in which the request leaves. When it throws, nothing leaves. */
  leaving?: () => void;
  onHeaders?: (h: Headers) => void;
  firstByteMs?: number;
  quietMs?: number;
}

/** One request of one attempt. Every byte to and from a provider passes here, so that nothing is hidden from us. */
export class Transport {
  readonly #o: TransportOptions;
  readonly #abort = new AbortController();
  #begun = false;
  /** The request may have reached the provider. */
  sent = false;
  timedOut = false;
  failure: HttpFailure | null = null;
  refused: unknown = null;
  unreachable = false;
  /** The connection broke before a byte of the answer came. The provider may have had the request, and may bill it. */
  broken = false;
  /** The socket is not one that this account alone can answer at, so nothing was sent. */
  misplaced: XinuError | null = null;

  constructor(o: TransportOptions) {
    this.#o = o;
    if (o.signal.aborted) this.#abort.abort();
    else o.signal.addEventListener('abort', () => this.close(), { once: true, signal: this.#abort.signal });
  }

  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  /** Closes the connection. */
  close(): void {
    this.#abort.abort();
  }

  /** For an adapter without HTTP, which sends in the same step in which this is done. */
  async pass(requestBytes: number): Promise<void> {
    await this.#ask(requestBytes);
    this.#leave();
  }

  async #ask(requestBytes: number): Promise<void> {
    if (this.#begun) throw new XinuError('provider_error', 'an attempt is one request');
    this.#begun = true;
    try {
      await this.#o.gate(requestBytes);
    } catch (e) {
      this.refused = e;
      throw e;
    }
  }

  #leave(): void {
    this.#abort.signal.throwIfAborted();
    try {
      this.#o.leaving?.();
    } catch (e) {
      this.refused = e;
      throw e;
    }
    this.sent = true;
  }

  async #open(): Promise<Socket | null> {
    try {
      return await lineTo(this.#o, this.#abort.signal);
    } catch (e) {
      if (e instanceof XinuError) this.misplaced = e;
      else {
        this.unreachable = true;
        this.broken = BROKEN.has(connectionCode(e) ?? '');
      }
      throw e;
    }
  }

  #timer(): { restart(ms: number): void; cancel(): void } {
    let timer: { cancel(): void } | null = null;
    const cancel = (): void => timer?.cancel();
    const restart = (ms: number): void => {
      cancel();
      timer = this.#o.clock.setTimer(ms, () => {
        this.timedOut = true;
        this.close();
      });
    };
    return { restart, cancel };
  }

  /** What the library calls in place of `fetch`. */
  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(`${this.#o.baseUrl}/`))
      throw new XinuError('provider_error', 'the library asked for another address');
    const body = typeof init?.body === 'string' ? init.body : '';
    await this.#ask(Buffer.byteLength(body));
    const headers = new Headers(init?.headers);
    headers.set('user-agent', 'xinud');
    const line = await this.#open();
    this.#leave();
    const timer = this.#timer();
    timer.restart(this.#o.firstByteMs ?? FIRST_BYTE_MS);
    let res: Response | null = null;
    try {
      const asked = { method: init?.method ?? 'POST', headers, body, signal: this.#abort.signal };
      res = await (line === null
        ? globalThis.fetch(url, { ...asked, redirect: 'manual' })
        : askOn(line, url, asked));
      this.#o.onHeaders?.(res.headers);
      if (!res.ok) {
        const text = await readText(res, ERROR_BODY_BYTES);
        this.failure = { status: res.status, headers: res.headers, body: text };
        timer.cancel();
        return new Response(text, { status: res.status >= 400 ? res.status : 502, headers: res.headers });
      }
    } catch (e) {
      timer.cancel();
      this.broken = res === null && !this.timedOut && BROKEN.has(connectionCode(e) ?? '');
      if (neverArrived(e)) {
        this.unreachable = true;
        this.sent = false;
      }
      throw e;
    }
    return new Response(this.#watched(res, timer), { status: res.status, headers: res.headers });
  };

  #watched(res: Response, timer: { restart(ms: number): void; cancel(): void }): ReadableStream<Uint8Array> {
    const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader();
    const quiet = this.#o.quietMs ?? QUIET_MS;
    return new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          const next = await reader?.read();
          if (next === undefined || next.done) {
            timer.cancel();
            c.close();
          } else {
            timer.restart(quiet);
            c.enqueue(next.value);
          }
        } catch (e) {
          timer.cancel();
          c.error(e);
        }
      },
      async cancel(why) {
        timer.cancel();
        await reader?.cancel(why);
      },
    });
  }
}

export async function readText(res: Response, most: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > most) break;
  }
  return Buffer.concat(chunks).subarray(0, most).toString('utf8');
}
