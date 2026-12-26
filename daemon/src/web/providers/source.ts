import type { IncomingHttpHeaders } from 'node:http';
import type { TokenUsage } from '../../models/types.ts';
import type { Clock } from '../../ports.ts';
import { XinuError } from '../../errors.ts';
import { visible } from '../fetch/visible.ts';
import { type Got, type Http, retryAfter } from '../http.ts';
import {
  type Found,
  type Freshness,
  type Outcome,
  type Question,
  type SearchResult,
  type Skip,
  SourceFailure,
} from '../types.ts';

/** What one answer used, as the service counted it. Null: it did not say. */
export interface Used {
  usage: TokenUsage | null;
  /** What the service itself says that it charges, in micro-dollars. */
  statedMicro?: number;
}
/** One request that can leave now. */
export interface Ready {
  /** The key that is sent. A new one ends the rest that a refused one began. */
  key: string;
  /** Under this name its price stands, and its use is counted. */
  bill: { provider: string; model: string };
  /** Where the price of its units stands, when it is not with that of its tokens. */
  unitsAt?: { provider: string; model: string };
  /** The most of it, for what is held. */
  most: { requestBytes: number; maxOutputTokens: number; units: TokenUsage['units'] };
  ask(signal: AbortSignal): Promise<{ found: Found; used: Used }>;
}
/** A place to ask, without what the installation adds: the owner's list, the price, the rest after a failure. */
export interface Source {
  /** The slug of its entry in `providers.yaml`. */
  name: string;
  /** For the owner. */
  title: string;
  rung: 2 | 3 | 4;
  kind: Question['kind'];
  costClass: 'free' | 'paid';
  /** It bills what it finds, so a single question can cost any sum unless something caps it (rule 12). */
  perItem?: { offeredMicro: number };
  /** It can hold a request to what is reserved for it, so that `billing.cap: enforced` in its entry says something. */
  hasCap?: true;
  ready(q: Question): Promise<Ready | Skip>;
}
export interface SourceParts {
  http: Http;
  clock: Clock;
  /** Null without one. */
  key(name: string): Promise<string | null>;
}

export const NO_TOKENS: TokenUsage = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };
const MOST_BYTES = 4_000_000;
const TITLE = 200;
const SNIPPET = 500;

export type Fields = Record<string, unknown>;
export const fields = (v: unknown): Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {};
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');
export const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.ceil(v) : null;

const OUTCOMES: Readonly<Record<number, Exclude<Outcome, 'ok'>>> = {
  ...{ 401: 'auth', 402: 'payment', 403: 'auth', 408: 'timeout', 429: 'rate_limit' },
};
const WHY: Readonly<Record<Exclude<Outcome, 'ok'>, string>> = {
  auth: 'it refused the key',
  payment: 'its credit is used up',
  rate_limit: 'too many requests',
  server: 'it is out of order',
  timeout: 'it did not answer in time',
};

/** What a status alone says. Null: the answer can be read. */
export function failureOf(
  status: number,
  h: IncomingHttpHeaders,
  now: number,
  more: Readonly<Record<number, Exclude<Outcome, 'ok'>>> = {},
): SourceFailure | null {
  if (status >= 200 && status < 300) return null;
  const outcome = more[status] ?? OUTCOMES[status] ?? (status >= 500 ? 'server' : null);
  if (outcome === null) return new SourceFailure(null, `it answered ${status}`);
  return new SourceFailure(outcome, WHY[outcome], outcome === 'rate_limit' ? retryAfter(h, now) : undefined);
}

/** Thrown when nobody knows whether the request was carried out, and so billed. */
export class Unanswered extends SourceFailure {}

/** Posts one question as JSON. */
export async function postJson(
  p: Pick<SourceParts, 'http' | 'clock'>,
  o: {
    url: string;
    headers: Record<string, string>;
    body: string;
    q: Question;
    source: string;
    signal: AbortSignal;
    totalMs: number;
    statuses?: Parameters<typeof failureOf>[3];
  },
): Promise<Fields> {
  let got: Got;
  try {
    got = await p.http.ask({
      ...{ url: new URL(o.url), method: 'POST', body: o.body, signal: o.signal },
      ...{ totalMs: o.totalMs, maxBytes: MOST_BYTES },
      headers: { 'content-type': 'application/json', accept: 'application/json', ...o.headers },
      asker: { credentialId: `search:${o.source}`, runId: o.q.runId },
    });
  } catch (e) {
    if (o.signal.aborted) throw e;
    if (e instanceof XinuError && e.code === 'timeout') throw new Unanswered('timeout', WHY.timeout);
    if (e instanceof XinuError && (e.code === 'policy_blocked' || e.code === 'paused'))
      throw new SourceFailure(null, e.message);
    throw new Unanswered('server', 'the connection broke off');
  }
  const failure = failureOf(got.status, got.headers, p.clock.now(), o.statuses);
  if (failure !== null) throw failure;
  try {
    return fields(JSON.parse(got.body.toString('utf8')));
  } catch {
    throw new Unanswered(null, 'its answer could not be read');
  }
}

const DAY = 24 * 60 * 60_000;
const DAYS: Record<Freshness, number> = { day: 1, week: 7, month: 31, year: 366 };
/** When the time that was asked for begins, in ISO form. */
export const sinceOf = (f: Freshness | undefined, now: number): string | undefined =>
  f === undefined ? undefined : new Date(now - DAYS[f] * DAY).toISOString();

const oneLine = (s: string, most: number): string => {
  const line = visible(s).replace(/\s+/g, ' ').trim();
  return line.length <= most ? line : `${line.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
};
/**
 * The results that have an address of the web, each once, in the order of the service. `since`: a day (`YYYY-MM-DD`);
 * what is known to be older is left out.
 */
export function resultsOf(
  given: { url: unknown; title: unknown; snippet: unknown; publishedAt?: unknown }[],
  provider: string,
  most: number,
  since = '',
): SearchResult[] {
  const seen = new Set<string>();
  return given
    .flatMap((r): Omit<SearchResult, 'rank'>[] => {
      const url = URL.parse(textOf(r.url));
      if (url === null || !/^https?:$/.test(url.protocol) || url.username !== '' || url.password !== '')
        return [];
      if (seen.has(url.href)) return [];
      seen.add(url.href);
      const at = Date.parse(textOf(r.publishedAt));
      const publishedAt = Number.isNaN(at) ? undefined : new Date(at).toISOString().slice(0, 10);
      if (publishedAt !== undefined && publishedAt < since) return [];
      return [
        {
          ...{ url: url.href, provider },
          title: oneLine(textOf(r.title), TITLE) || url.hostname,
          snippet: oneLine(textOf(r.snippet), SNIPPET),
          ...(publishedAt === undefined ? {} : { publishedAt }),
        },
      ];
    })
    .slice(0, most)
    .map((r, i) => ({ ...r, rank: i + 1 }));
}
