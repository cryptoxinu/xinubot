import type { IncomingHttpHeaders } from 'node:http';
import { XinuError } from '../../errors.ts';
import { isControlSite } from '../../policy/hard-blocks.ts';
import type { Clock } from '../../ports.ts';
import { plainAddress } from '../address-record.ts';
import { type CacheKey, DAY_MS, GONE_MS, type WebCache } from '../cache.ts';
import type { Got, Http } from '../http.ts';
import { FROM_WEB } from '../results.ts';
import { decoded } from './decode.ts';
import type { Extractor } from './extractor.ts';
import { Gate } from './gate.ts';
import { visible } from './visible.ts';
import { type Unread, charsetOf, isChallenge, kindOf, refusedBy } from './signals.ts';

/** Rules 17 to 20. */
const MOST_HOPS = 5;
const TOTAL_MS = 30_000;
const MOST_BYTES = 10_000_000;
const ENOUGH = 200;
const AT_ONCE = { all: 8, run: 5, host: 2 };
/** Text of a page that is longer than this is of no use to anybody here, and would fill the cache. */
const MOST_TEXT = 2_000_000;
const START = 65_536;

/** A page as it was read, before anything is cut off for the model. */
export interface Page {
  finalUrl: string;
  title: string;
  text: string;
  via: 'local' | `reader:${string}`;
  note?: string;
  card?: { site: string; icon?: string; picture?: string };
}
export type Fetched =
  | { status: 'ok'; page: Page; cached: boolean; retrievedAt: number }
  | { status: 'not_read'; reason: Unread }
  | { status: 'error'; error: XinuError };
type Kept = { page: Page } | { gone: number };

export interface FetchOrder {
  space: string;
  url: string;
  runId?: string;
  signal: AbortSignal;
  maxAgeMs?: number;
  /** The one listed reader, when it may be asked for this space. */
  reader?: (url: string, signal: AbortSignal) => Promise<{ title: string; text: string } | null>;
}

export interface Follow {
  signal: AbortSignal;
  runId?: string;
  /** The reviewed row that the address was made from, for the log. */
  source?: string;
  accept: string;
  maxBytes: number;
  /** Where a redirect may lead, when not everywhere. */
  within?: (next: URL) => boolean;
}

const no = (code: 'policy_blocked' | 'unsupported' | 'not_found' | 'tool_failed', why: string): XinuError =>
  new XinuError(code, why);

/** The address that is asked for, or why it is none that is opened (rule 18). */
export function openable(given: string): URL {
  const u = URL.parse(given);
  if (u === null) throw new XinuError('invalid_argument', 'this is no address');
  if (u.username !== '' || u.password !== '')
    throw no('policy_blocked', 'an address with a name or a password in it is not opened');
  const url = plainAddress(given);
  if (url === null) throw no('policy_blocked', 'only pages of the web are opened');
  if (isControlSite(url)) throw no('policy_blocked', 'this page belongs to the owner alone');
  return url;
}

/** Opens pages: each as one plain request, by the guarded way, and never as somebody (rules 17 to 24). */
export class PageFetcher {
  readonly #p: { http: Http; cache: WebCache; clock: Clock; extractor: Extractor };
  readonly #gate = new Gate(AT_ONCE);
  /** Told of every page that was opened and read, and that may be kept. */
  onRead: ((o: FetchOrder, page: Page) => void) | null = null;

  constructor(p: { http: Http; cache: WebCache; clock: Clock; extractor: Extractor }) {
    this.#p = p;
  }

  async open(o: FetchOrder): Promise<Fetched> {
    try {
      const url = openable(o.url);
      const { cache, clock } = this.#p;
      const key: CacheKey = { kind: 'fetch', space: o.space, url: url.href };
      const kept = await cache.get<Kept>(key, o.maxAgeMs);
      if (kept !== null) {
        if ('gone' in kept.value) throw gone(kept.value.gone);
        return { status: 'ok', page: kept.value.page, cached: true, retrievedAt: kept.fetchedAt };
      }
      // Those who ask for the same address with and without a reader do not get the same answer.
      const flight = { ...key, reader: o.reader !== undefined };
      return await cache.shared(flight, o.signal, async (signal): Promise<Fetched> => {
        const keys = ['all:', `run:${o.runId ?? 'owner'}`, `host:${url.hostname}`];
        const got = await this.#gate.in(keys, signal, () => this.#get(url, { ...o, signal }));
        if (!('page' in got)) return { status: 'not_read', reason: got.unread };
        cache.put(key, { value: { page: got.page } satisfies Kept, labels: FROM_WEB, ttl: got.ttl });
        if (got.ttl > 0) this.onRead?.(o, got.page);
        return { status: 'ok', page: got.page, cached: false, retrievedAt: clock.now() };
      });
    } catch (e) {
      if (o.signal.aborted) throw e;
      return {
        status: 'error',
        error: e instanceof XinuError ? e : no('tool_failed', 'the page could not be read'),
      };
    }
  }

  /** One answer after all redirects, each a request of its own to an address that is checked again (rule 19). */
  async follow(start: URL, o: Follow): Promise<{ got: Got; url: URL }> {
    const { http, clock } = this.#p;
    const end = clock.elapsed() + TOTAL_MS;
    let url = start;
    for (let hop = 0; ; hop++) {
      const got = await http.ask({
        ...{ url, signal: o.signal, totalMs: Math.max(1, end - clock.elapsed()), maxBytes: o.maxBytes },
        headers: { accept: o.accept, 'accept-language': 'en, *;q=0.5' },
        asker: {
          credentialId: 'fetch',
          ...(o.runId === undefined ? {} : { runId: o.runId }),
          ...(o.source === undefined ? {} : { source: o.source }),
        },
        wants: (status) => !isRedirect(status),
      });
      const { location } = got.headers;
      if (!isRedirect(got.status) || location === undefined) return { got, url };
      if (hop === MOST_HOPS)
        throw no('unsupported', 'the site sends from one address to the next without an end');
      const next = openable(URL.parse(location, url)?.href ?? '');
      if (o.within?.(next) === false) throw no('policy_blocked', 'the site sends to another site');
      url = next;
    }
  }

  async #get(start: URL, o: FetchOrder): Promise<{ page: Page; ttl: number } | { unread: Unread }> {
    const accept = 'text/html, application/xhtml+xml, text/markdown;q=0.9, application/pdf;q=0.8, */*;q=0.5';
    const { got, url } = await this.follow(start, { ...o, accept, maxBytes: MOST_BYTES });
    const { status, headers, body } = got;
    const type = headers['content-type'];
    const beginning = body.subarray(0, START).toString('latin1');
    if (status === 404 || status === 410) {
      const key: CacheKey = { kind: 'fetch', space: o.space, url: start.href };
      this.#p.cache.put(key, { value: { gone: status } satisfies Kept, labels: FROM_WEB, ttl: GONE_MS });
      throw gone(status);
    }
    const refused = refusedBy(status);
    if (refused !== null) return { unread: isChallenge(headers, beginning, null) ? 'challenge' : refused };
    if (status < 200 || status >= 300) throw no('tool_failed', `the site answered with the error ${status}`);
    const kind = kindOf(type, body);
    if (kind === null) {
      if (body.length === 0) return { unread: 'refused' };
      throw no('unsupported', 'this is no page, text or PDF, so it is not read');
    }
    const ttl = lifeOf(headers);
    const finalUrl = url.href;
    const charset = charsetOf(type);
    if (kind === 'text') {
      const text = visible(decoded(body, charset)).slice(0, MOST_TEXT);
      return { page: { finalUrl, title: '', text, via: 'local' }, ttl };
    }
    const read = await this.#p.extractor.read({
      ...{ kind, bytes: Uint8Array.from(body), url: finalUrl },
      ...(charset === undefined ? {} : { charset }),
    });
    const { title, site, icon, picture, scripts, payers, pagesLeft } = read;
    const text = read.text.slice(0, MOST_TEXT);
    if (kind === 'html' && isChallenge(headers, beginning, text)) return { unread: 'challenge' };
    const card = {
      site,
      ...(icon === undefined ? {} : { icon }),
      ...(picture === undefined ? {} : { picture }),
    };
    const page: Page = { finalUrl, title, text, via: 'local', card };
    if (kind === 'pdf') {
      if (text === '') throw no('unsupported', 'this PDF holds pictures and no text');
      const note = pagesLeft === undefined ? {} : { note: `${pagesLeft} more pages of it are not read` };
      return { page: { ...page, ...note }, ttl };
    }
    if (text.length >= ENOUGH) {
      const note = payers ? { note: 'the site says that the whole text is for subscribers' } : {};
      return { page: { ...page, ...note }, ttl };
    }
    // A short page that needs nothing else is a short page.
    if (scripts === 0) return text === '' ? { unread: 'refused' } : { page, ttl };
    const more = (await o.reader?.(finalUrl, o.signal)) ?? null;
    if (more !== null && more.text.length > text.length)
      return {
        page: {
          ...page,
          ...more,
          title: more.title || title,
          text: visible(more.text).slice(0, MOST_TEXT),
          via: 'reader:jina',
        },
        ttl,
      };
    if (payers) return { unread: 'paywall' };
    if (text.length < ENOUGH / 4) return { unread: 'needs_script' };
    return { page: { ...page, note: 'little text: the rest may come only in a browser' }, ttl };
  }
}

const isRedirect = (status: number): boolean => [301, 302, 303, 307, 308].includes(status);
const gone = (status: number): XinuError =>
  no('not_found', status === 410 ? 'the site has removed this page' : 'the site has no such page');

/** A day, or as long as the site says when that is less (rule 15). */
export function lifeOf(h: IncomingHttpHeaders): number {
  const said = (h['cache-control'] ?? '').toLowerCase();
  if (/\bno-(?:store|cache)\b/.test(said)) return 0;
  const age = /(?:^|[\s,])max-age\s*=\s*"?(\d{1,10})/.exec(said)?.[1];
  return age === undefined ? DAY_MS : Math.min(DAY_MS, Number(age) * 1000);
}
