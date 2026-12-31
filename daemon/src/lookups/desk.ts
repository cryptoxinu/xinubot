import type { Json } from '@xinu/proto';
import type { Audience } from '../engine/automation-visibility.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { CircuitBreaker } from '../web/breaker.ts';
import { type CacheKey, type WebCache, whose } from '../web/cache.ts';
import { FROM_WEB } from '../web/results.ts';
import type { ReviewedSources } from '../web/reviewed.ts';
import type { Outcome } from '../web/types.ts';
import { SERVICES, type Service } from './services.ts';

const DAY = 24 * 60 * 60_000;

/** Who asks, and how long they wait. */
export interface Asker {
  /** Of the bot: what one space has read, no other one is given (L16, rule 15). */
  space: string;
  /** For whom the answer is. Another audience asks for itself, and nobody is told what this one asked. */
  audience: Audience;
  signal: AbortSignal;
}
export interface Question<T extends Json> extends Asker {
  service: Service;
  /** Its row in `origins.json`. */
  row: string;
  values: Readonly<Record<string, string | number>>;
  /** An answer that is no older than this is taken as it is, and nobody is asked. */
  freshMs: number;
  /** So old it may be when the service does not answer. Whoever shows it says how old it is. */
  keepMs: number;
  /** The answer is no JSON: `read` gets its text. */
  isText?: true;
  /** Asked at the place of the owner's phone: false, and neither the question nor its answer is kept (R-589). */
  isKept?: boolean;
  /** Takes out of the answer what is needed, and throws at one that is not what it should be. */
  read(answer: unknown): T;
}
export interface Answered<T> {
  value: T;
  /** When the service gave it. */
  readAt: number;
}

export interface DeskParts {
  clock: Clock;
  sources: () => ReviewedSources;
  cache: () => WebCache;
  breaker: () => CircuitBreaker;
  isOn: (service: Service) => boolean;
  /** So long the starts of two requests to one row lie apart at least. */
  gaps: Readonly<Record<string, number>>;
}

/**
 * The one way to the public services of `services.ts`: only while the owner's switch is on, one question for all of one
 * audience who ask the same, what was read lately before anybody is asked again, and a rest for a service that does not answer.
 */
export class LookupDesk {
  readonly #p: DeskParts;
  readonly #next = new Map<string, number>();

  constructor(p: DeskParts) {
    this.#p = p;
  }

  async ask<T extends Json>(q: Question<T>): Promise<Answered<T>> {
    this.#requireOn(q.service);
    const values = Object.fromEntries(Object.entries(q.values).map(([k, v]) => [k, String(v)]));
    const privateTo = whose(q.audience);
    // Nobody can say for whom this is, or it is asked at the place of the owner's phone: no copy is looked for and none is left.
    if (privateTo === null || q.isKept === false) return this.#fetch(q, null, q.signal);
    const key: CacheKey = { kind: 'fetch', space: q.space, privateTo, row: q.row, values };
    const cache = this.#p.cache();
    const kept = async (maxAge: number): Promise<Answered<T> | null> => {
      const found = await cache.get<T>(key, maxAge);
      return found === null ? null : { value: found.value, readAt: found.fetchedAt };
    };
    const fresh = await kept(q.freshMs);
    if (fresh !== null) return fresh;
    try {
      return await cache.shared(key, q.signal, (signal) => this.#fetch(q, key, signal));
    } catch (e) {
      if (q.signal.aborted || !(e instanceof XinuError) || SAYS_NO.has(e.code)) throw e;
      const old = await kept(q.keepMs);
      if (old !== null) return old;
      throw e;
    }
  }

  #requireOn(service: Service): void {
    if (!this.#p.isOn(service))
      throw new XinuError('policy_blocked', `the owner has not switched on ${SERVICES[service].name}`);
  }

  async #fetch<T extends Json>(
    q: Question<T>,
    key: CacheKey | null,
    signal: AbortSignal,
  ): Promise<Answered<T>> {
    const breaker = this.#p.breaker();
    const { asks } = SERVICES[q.service];
    const name = `lookup:${q.row}`;
    await this.#turn(q.row, signal);
    // The owner may have switched it off while this waited.
    this.#requireOn(q.service);
    if (!breaker.allow(name).ok) throw new XinuError('tool_failed', `${asks} does not answer at the moment`);
    let text: string;
    try {
      text = await this.#p.sources().ask(q.row, q.values, signal);
    } catch (e) {
      if (signal.aborted) breaker.unused(name);
      else this.#note(name, e);
      throw e;
    }
    let value: T;
    try {
      value = q.read(q.isText === true ? text : JSON.parse(text));
    } catch {
      breaker.report(name, 'server');
      throw new XinuError('tool_failed', `the answer of ${asks} cannot be read`);
    }
    breaker.report(name, 'ok');
    if (key !== null) this.#p.cache().put(key, { value, labels: FROM_WEB, ttl: q.keepMs });
    return { value, readAt: this.#p.clock.now() };
  }

  #note(name: string, e: unknown): void {
    const breaker = this.#p.breaker();
    const { status, retryAfterMs } = e instanceof XinuError ? (e.details ?? {}) : {};
    const outcome = outcomeOf(e, status);
    if (outcome === null) return breaker.unused(name);
    // There is no key that it could refuse. Whoever is turned away stays away for a day.
    const wait = status === 403 ? DAY : typeof retryAfterMs === 'number' ? retryAfterMs : undefined;
    breaker.report(name, outcome, wait === undefined ? {} : { retryAfterMs: wait });
  }

  /** Waits for its turn, in the order in which it was asked. */
  async #turn(row: string, signal: AbortSignal): Promise<void> {
    const gap = this.#p.gaps[row];
    if (gap === undefined) return;
    const { clock } = this.#p;
    const now = clock.elapsed();
    const at = Math.max(now, this.#next.get(row) ?? 0);
    this.#next.set(row, at + gap);
    if (at === now) return;
    const { promise, resolve, reject } = Promise.withResolvers<undefined>();
    const left = (): void => reject(signal.reason as Error);
    const timer = clock.setTimer(at - now, () => resolve(undefined));
    if (signal.aborted) left();
    signal.addEventListener('abort', left, { once: true });
    try {
      await promise;
    } finally {
      timer.cancel();
      signal.removeEventListener('abort', left);
    }
  }
}

/** A no of our own rules. What was read before does not stand in for it. */
const SAYS_NO: ReadonlySet<string> = new Set(['policy_blocked', 'paused', 'invalid_argument']);

function outcomeOf(e: unknown, status: Json | undefined): Exclude<Outcome, 'ok'> | null {
  if (typeof status === 'number') {
    if (status === 403 || status === 429) return 'rate_limit';
    return status >= 500 ? 'server' : null;
  }
  const code = e instanceof XinuError ? e.code : null;
  if (code === 'timeout') return 'timeout';
  return code === 'policy_blocked' || code === 'paused' ? null : 'server';
}
