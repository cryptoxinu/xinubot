import { withDeadline } from '../clock.ts';
import type { Clock } from '../ports.ts';
import { readProvider } from './listing.ts';
import type { EndpointProfile, Profile } from './profiles.ts';
import { isClaudeProxy } from './switch-policy.ts';
import { readText, resetTime } from './transport.ts';
import type { QuotaCount, QuotaSeen } from './types.ts';

const FRESH_MS = 5 * 60_000;
const MAX_BYTES = 8192;
const TIMEOUT_MS = 1200;
const COUNTS = ['requests', 'tokens', 'inputTokens', 'outputTokens', 'window'] as const;

/** A count ends at its own reset. The optional endpoint reports a snapshot, not a new allowance. */
export function inForce(q: QuotaSeen | undefined, now: number): QuotaSeen | null {
  if (q === undefined) return null;
  const counts = COUNTS.flatMap((kind) => {
    const c = q[kind];
    return c === undefined || (c.resetsAt !== undefined && c.resetsAt <= now) ? [] : [[kind, c] as const];
  });
  return counts.length === 0 ? null : { ...Object.fromEntries(counts), seenAt: q.seenAt };
}

/** Keep the percentage and reset together, including when the shortest window is not the tightest. */
export function tightest(q: QuotaSeen | undefined): QuotaCount | undefined {
  const ratio = (c: QuotaCount): number => (c.left === 0 ? 0 : c.left / (c.of ?? 0));
  return COUNTS.flatMap((kind) => q?.[kind] ?? [])
    .filter((c) => c.left === 0 || c.of !== undefined)
    .toSorted((a, b) => ratio(a) - ratio(b) || (b.resetsAt ?? 0) - (a.resetsAt ?? 0))[0];
}

function windowOf(value: unknown, now: number): QuotaCount | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  const used = row['usedPct'] ?? row['used_pct'] ?? row['utilization'];
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return undefined;
  const reset = row['resetsAt'] ?? row['resets_at'];
  const left = 100 - used;
  if (reset === undefined) return { left, of: 100, snapshot: true };
  const at = resetTime(reset);
  return at > now ? { left, of: 100, resetsAt: at } : undefined;
}

/** No identity, text or other fields from an optional proxy response leave this function. */
export function proxyWindow(value: unknown, now: number): QuotaCount | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  return [value, row['five_hour'], row['seven_day']]
    .flatMap((v) => windowOf(v, now) ?? [])
    .toSorted((a, b) => a.left - b.left || (b.resetsAt ?? 0) - (a.resetsAt ?? 0))[0];
}

type ReadKey = (p: EndpointProfile) => Promise<string | null>;

interface Observed {
  binding: number;
  heard?: QuotaSeen;
  checked?: number;
  window?: QuotaCount;
  pending?: Promise<void>;
}

/** One cache per daemon. Replacing a key or moving a sign-in leaves the previous observation behind. */
export class ProxyUsage {
  readonly #clock: Clock;
  readonly #cache = new Map<string, Observed>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  #entry(p: EndpointProfile): Observed {
    const old = this.#cache.get(p.profile);
    if (old !== undefined && old.binding >= p.binding) return old;
    const next = { binding: p.binding };
    this.#cache.set(p.profile, next);
    return next;
  }

  heard(p: EndpointProfile, q: QuotaSeen): void {
    const entry = this.#entry(p);
    if (entry.binding === p.binding) entry.heard = q;
  }

  read(p: Profile): QuotaSeen | null {
    const entry = this.#cache.get(p.profile);
    if (entry === undefined || entry.binding !== p.binding || !isClaudeProxy(p)) return null;
    const now = this.#clock.now();
    const { heard, checked, window } = entry;
    const live = heard !== undefined && now < heard.seenAt + FRESH_MS ? inForce(heard, now) : null;
    if (live !== null && tightest(live) !== undefined) return live;
    if (checked === undefined || window === undefined || now >= checked + FRESH_MS) return live;
    return inForce({ ...live, window, seenAt: checked }, now);
  }

  /** A snapshot without a reset can inform the owner but never block an actual request. */
  until(p: Profile): number | undefined {
    const c = tightest(this.read(p) ?? undefined);
    return c?.left === 0 ? c.resetsAt : undefined;
  }

  async refresh(profiles: readonly Profile[], key: ReadKey): Promise<void> {
    const live = new Set(profiles.map((p) => p.profile));
    for (const id of this.#cache.keys()) if (!live.has(id)) this.#cache.delete(id);
    await Promise.all(
      profiles.map(async (p) => {
        if (p.kind !== 'endpoint' || !isClaudeProxy(p) || p.paused || p.signInLost) return;
        const entry = this.#entry(p);
        if (entry.pending !== undefined) return entry.pending;
        const now = this.#clock.now();
        if (entry.checked !== undefined && now < entry.checked + FRESH_MS) return;
        if (tightest(this.read(p) ?? undefined) !== undefined) return;
        entry.checked = now;
        delete entry.window;
        entry.pending = this.#look(p, key, entry).finally(() => {
          delete entry.pending;
        });
        await entry.pending;
      }),
    );
  }

  async #look(p: EndpointProfile, key: ReadKey, entry: Observed): Promise<void> {
    const abort = new AbortController();
    const work = async (): Promise<QuotaCount | undefined> => {
      const secret = await key(p);
      abort.signal.throwIfAborted();
      const res = await readProvider(p, secret, 'usage', abort.signal);
      if (!res.ok) {
        await res.body?.cancel();
        return;
      }
      const text = await readText(res, MAX_BYTES + 1);
      if (Buffer.byteLength(text) > MAX_BYTES) return;
      return proxyWindow(JSON.parse(text), this.#clock.now());
    };
    try {
      const window = await withDeadline(this.#clock, TIMEOUT_MS, work(), () => new Error('usage timed out'));
      if (window !== undefined) entry.window = window;
    } catch {
      // This resource is optional. Cache misses too, without logging the key or any part of the reply.
      return;
    } finally {
      abort.abort();
    }
  }
}
