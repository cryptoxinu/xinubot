import type { IncomingHttpHeaders } from 'node:http';
import type { Audience } from '../../engine/automation-visibility.ts';
import { XinuError } from '../../errors.ts';
import { isControlSite } from '../../policy/hard-blocks.ts';
import type { Clock } from '../../ports.ts';
import { plainAddress } from '../address-record.ts';
import { type CacheKey, DAY_MS, GONE_MS, type WebCache, whose } from '../cache.ts';
import { type Got, type Http, retryAfter } from '../http.ts';
import { FROM_WEB } from '../results.ts';
import { decoded } from './decode.ts';
import { MOST_TEXT, type Read } from './extract-job.ts';
import type { Extractor } from './extractor.ts';
import type { PageMedia } from './media.ts';
import { Gate } from './gate.ts';
import { visible } from './visible.ts';
import { type Unread, charsetOf, isChallenge, kindOf, refusedBy } from './signals.ts';

/** Rules 17 to 20. */
const MOST_HOPS = 5;
const TOTAL_MS = 30_000;
const MOST_BYTES = 10_000_000;
/** For a recording of some hours. */
const SOUND_MS = 10 * 60_000;
const ENOUGH = 200;
const AT_ONCE = { all: 8, run: 5, host: 2 };
const CUT = `only the first ${MOST_TEXT.toLocaleString('en-US')} characters are kept`;
const START = 65_536;
/** So many words that nobody is shown are worth a word: fewer are labels. */
const MANY_HIDDEN = 5;
const MANY_BESIDE = 50;
const FEW_WORDS = 20;
const LITTLE = 'little text: the rest may come only in a browser';
/** A page with a field for a password and more text than this has let us in. */
const SHORT = 1500;

/** How long a site rests that refuses or is out of order: as long as it says, and else this. */
const MINUTE = 60_000;
const REST = {
  least: MINUTE,
  most: DAY_MS,
  tooMany: 10 * MINUTE,
  closed: 5 * MINUTE,
  broken: MINUTE,
} as const;

/** A page as it was read, before anything is cut off for the model. */
export interface Page {
  finalUrl: string;
  title: string;
  text: string;
  via: 'local' | `reader:${string}`;
  publishedAt?: string;
  author?: string;
  note?: string;
  /** The places that were asked for. */
  parts?: string[];
  /** The addresses of feeds that it names. */
  feeds?: string[];
  /** The captions and recordings that it offers. */
  media?: PageMedia[];
  card?: { site: string; icon?: string; picture?: string };
}
export type Fetched =
  | { status: 'ok'; page: Page; cached: boolean; retrievedAt: number }
  | { status: 'not_read'; reason: Unread; until?: number }
  | { status: 'error'; error: XinuError };
type Kept = { page: Page } | { gone: number };
/** What all get that wait for one request. */
interface Flown {
  read: Fetched;
  mayKeep: boolean;
}
interface Rest {
  status: number;
  until: number;
}

export interface FetchOrder {
  space: string;
  url: string;
  /**
   * Who may be told that this page was read. Only their own copy of it is asked for and kept, so that no answer tells one of
   * them what another has read. Whoever cannot say it says `nobody`, and has none.
   */
  audience: Audience;
  runId?: string;
  signal: AbortSignal;
  maxAgeMs?: number;
  /** The places of the page that are wanted by themselves, as a CSS selector. */
  select?: string;
  /** The one listed reader, when it may be asked for this space. */
  reader?: (url: string, signal: AbortSignal) => Promise<{ title: string; text: string } | null>;
  /** Asked of each other address that a site sends on to, also of a page that is kept. It throws where nobody may go. */
  mayGo?: (next: URL) => void;
}

export interface SoundOrder extends Pick<
  FetchOrder,
  'space' | 'url' | 'audience' | 'runId' | 'signal' | 'mayGo'
> {
  maxBytes: number;
  into: (part: Buffer) => Promise<void>;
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
  /** Waited for before a redirect is followed. It throws when nobody is to be asked there now. */
  before?: (next: URL) => Promise<void>;
  /** For what takes longer than a page: the whole time, and how long the site may be silent. */
  totalMs?: number;
  idleMs?: number;
  /** Takes the answer as it comes, when `wants` says yes to it. */
  into?: (part: Buffer) => Promise<void>;
  wants?: (status: number, headers: IncomingHttpHeaders) => boolean;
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
  /** Those who read for nobody share no request either. */
  #alone = 0;
  /**
   * Told of every page that somebody got and that may be kept, for each who asked. `isKept`: it was there already, or came
   * for another one at the same time.
   */
  onRead: ((o: FetchOrder & { isKept: boolean }, page: Page) => void) | null = null;

  constructor(p: { http: Http; cache: WebCache; clock: Clock; extractor: Extractor }) {
    this.#p = p;
  }

  async open(o: FetchOrder): Promise<Fetched> {
    try {
      const url = openable(o.url);
      const { cache, clock } = this.#p;
      const privateTo = whose(o.audience);
      const own = pageOf(o.space, privateTo, url.href);
      // The text is the same, but the places are not kept with it.
      const key: CacheKey = { ...own, ...(o.select === undefined ? {} : { select: o.select }) };
      // Another run may have opened it, for which other rules hold.
      const mayEnd = ({ finalUrl }: Page): void => {
        if (finalUrl !== url.href) o.mayGo?.(new URL(finalUrl));
      };
      const kept = privateTo === null ? null : await cache.get<Kept>(key, o.maxAgeMs);
      if (kept !== null) {
        if ('gone' in kept.value) throw gone(kept.value.gone);
        mayEnd(kept.value.page);
        this.onRead?.({ ...o, isKept: true }, kept.value.page);
        return { status: 'ok', page: kept.value.page, cached: true, retrievedAt: kept.fetchedAt };
      }
      const mayAsk = (at: URL): Promise<void> => this.#mayAsk(own, at);
      const before = async (next: URL): Promise<void> => {
        o.mayGo?.(next);
        await mayAsk(next);
      };
      await mayAsk(url);
      // Those who ask for the same address with and without a reader do not get the same answer, nor do those whom a rule
      // of the owner keeps from where it may lead.
      const held = o.mayGo === undefined ? {} : { heldFor: o.runId ?? 'owner' };
      const alone = privateTo === null ? { alone: ++this.#alone } : {};
      const flight = { ...key, reader: o.reader !== undefined, ...held, ...alone };
      let isMine = false;
      const { read, mayKeep } = await cache.shared(flight, o.signal, async (signal): Promise<Flown> => {
        isMine = true;
        const keys = ['all:', `run:${o.runId ?? 'owner'}`, `host:${url.hostname}`];
        const got = await this.#gate.in(keys, signal, async () => {
          // While it waited for its turn, another page may have been told that the site wants rest.
          await mayAsk(url);
          return this.#get(url, { ...o, signal, before }, own);
        });
        if (!('page' in got))
          return {
            read: {
              ...{ status: 'not_read', reason: got.unread },
              ...(got.until === undefined ? {} : { until: got.until }),
            },
            mayKeep: false,
          };
        if (privateTo !== null)
          cache.put(key, { value: { page: got.page } satisfies Kept, labels: FROM_WEB, ttl: got.ttl });
        return {
          read: { status: 'ok', page: got.page, cached: false, retrievedAt: clock.now() },
          mayKeep: got.ttl > 0,
        };
      });
      if (read.status === 'ok') {
        mayEnd(read.page);
        if (mayKeep) this.onRead?.({ ...o, isKept: !isMine }, read.page);
      }
      return read;
    } catch (e) {
      if (o.signal.aborted) throw e;
      if (e instanceof AtRest) return resting(e.rest);
      return {
        status: 'error',
        error: e instanceof XinuError ? e : no('tool_failed', 'the page could not be read'),
      };
    }
  }

  /** Throws while the address or its whole site rests. */
  async #mayAsk(own: CacheKey, { href, origin }: URL): Promise<void> {
    for (const key of [restOf(own, href), siteRests(own.space, origin)]) {
      const rest = await this.#p.cache.get<Rest>(key);
      if (rest !== null) throw new AtRest(rest.value);
    }
  }

  /** One answer after all redirects, each a request of its own to an address that is checked again (rule 19). */
  async follow(start: URL, o: Follow): Promise<{ got: Got; url: URL }> {
    const { http, clock } = this.#p;
    const end = clock.elapsed() + (o.totalMs ?? TOTAL_MS);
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
        wants: (status, headers) => !isRedirect(status) && o.wants?.(status, headers) !== false,
        ...(o.idleMs === undefined ? {} : { idleMs: o.idleMs }),
        ...(o.into === undefined ? {} : { into: o.into }),
      });
      const { location } = got.headers;
      if (!isRedirect(got.status) || location === undefined) return { got, url };
      if (hop === MOST_HOPS)
        throw no('unsupported', 'the site sends from one address to the next without an end');
      const next = openable(URL.parse(location, url)?.href ?? '');
      if (o.within?.(next) === false) throw no('policy_blocked', 'the site sends to another site');
      await o.before?.(next);
      url = next;
    }
  }

  /** Brings a recording that a site offers to everybody, piece by piece to `into`. Nothing of it is kept here. */
  async sound(o: SoundOrder): Promise<{ url: URL; type: string }> {
    const start = openable(o.url);
    const own = pageOf(o.space, whose(o.audience), start.href);
    const mayAsk = (at: URL): Promise<void> => this.#mayAsk(own, at);
    const keys = ['all:', `run:${o.runId ?? 'owner'}`, `host:${start.hostname}`];
    try {
      await mayAsk(start);
      const { got, url } = await this.#gate.in(keys, o.signal, () =>
        this.follow(start, {
          ...{ signal: o.signal, accept: 'audio/*, video/*;q=0.8', maxBytes: o.maxBytes, into: o.into },
          ...(o.runId === undefined ? {} : { runId: o.runId }),
          ...{ totalMs: SOUND_MS, idleMs: TOTAL_MS },
          wants: (status, headers) => status === 200 && isSound(headers),
          async before(next) {
            o.mayGo?.(next);
            await mayAsk(next);
          },
        }),
      );
      const { status, headers } = got;
      if (status === 404 || status === 410) throw gone(status);
      if (status === 429 || status >= 500) throw broken(this.#rest(own, url, got));
      if (status !== 200) throw no('unsupported', 'the site does not give this recording to a program');
      if (!isSound(headers)) throw no('unsupported', 'this is no recording');
      return { url, type: essenceOf(headers) };
    } catch (e) {
      if (e instanceof AtRest) throw broken(e.rest);
      throw e;
    }
  }

  async #get(
    start: URL,
    o: FetchOrder & Pick<Follow, 'before'>,
    key: CacheKey,
  ): Promise<{ page: Page; ttl: number } | { unread: Unread; until?: number }> {
    const accept = 'text/html, application/xhtml+xml, text/markdown;q=0.9, application/pdf;q=0.8, */*;q=0.5';
    const { got, url } = await this.follow(start, { ...o, accept, maxBytes: MOST_BYTES });
    const { status, headers, body } = got;
    const type = headers['content-type'];
    const beginning = body.subarray(0, START).toString('latin1');
    if (status === 404 || status === 410) {
      if (key.privateTo !== null)
        this.#p.cache.put(key, { value: { gone: status } satisfies Kept, labels: FROM_WEB, ttl: GONE_MS });
      throw gone(status);
    }
    const refused = refusedBy(status);
    const rest = status === 429 || status >= 500 ? this.#rest(key, url, got) : null;
    if (refused !== null)
      return {
        unread: isChallenge(headers, beginning, null) ? 'challenge' : refused,
        ...(rest === null ? {} : { until: rest.until }),
      };
    if (rest !== null) throw broken(rest);
    if (status < 200 || status >= 300) throw no('tool_failed', `the site answered with the error ${status}`);
    // The page is there again, whether it can be read or not. What a site shows until it has seen a person says nothing of it.
    if (!isChallenge(headers, beginning, null)) await this.#notGone(key);
    const kind = kindOf(type, body);
    if (kind === null) {
      if (body.length === 0) return { unread: 'refused' };
      throw no('unsupported', 'this is no page, text or PDF, so it is not read');
    }
    const ttl = lifeOf(headers);
    const finalUrl = url.href;
    const charset = charsetOf(type);
    if (kind === 'text') {
      const text = visible(decoded(body, charset));
      return { page: { finalUrl, title: '', via: 'local', ...keptOf(text) }, ttl };
    }
    const job = {
      ...{ kind, url: finalUrl },
      ...(charset === undefined ? {} : { charset }),
      ...(o.select === undefined ? {} : { select: o.select }),
    };
    const read = await this.#p.extractor.read(o.runId ?? 'owner', job, body);
    const { title, site, icon, picture, scripts, payers, pagesLeft, publishedAt, author } = read;
    const { text, note: cut } = keptOf(read.text);
    if (kind === 'html' && isChallenge(headers, beginning, text)) return { unread: 'challenge' };
    const card = {
      site,
      ...(icon === undefined ? {} : { icon }),
      ...(picture === undefined ? {} : { picture }),
    };
    const page: Page = {
      ...{ finalUrl, title, via: 'local', card },
      text: read.edge === undefined ? text : `${text}\n\n## At the edge of the page\n\n${read.edge}`.trim(),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(author === undefined ? {} : { author }),
      ...(read.parts === undefined ? {} : { parts: read.parts }),
      ...(read.feeds === undefined ? {} : { feeds: read.feeds }),
      ...(read.media === undefined ? {} : { media: read.media }),
    };
    const noted = (...more: string[]): Page => {
      const notes = [...(cut === undefined ? [] : [cut]), ...more, ...notesOf(read)];
      return notes.length === 0 ? page : { ...page, note: notes.join('; ') };
    };
    if (kind === 'pdf') {
      if (text === '') throw no('unsupported', 'this PDF holds pictures and no text');
      return {
        page: noted(...(pagesLeft === undefined ? [] : [`${pagesLeft} more pages of it are not read`])),
        ttl,
      };
    }
    // What was wanted is there, however little stands around it.
    if (read.parts !== undefined && read.parts.length > 0) return { page: noted(), ttl };
    // With scripts, addresses alone say nothing of whether the text is there.
    const size = scripts === 0 ? text.length : withoutAddresses(text).length;
    if (size >= ENOUGH) {
      return {
        page: noted(
          ...(payers ? ['the site says that the whole text is for subscribers'] : []),
          ...(scripts > 0 && isOnlyLinks(text) ? [LITTLE] : []),
        ),
        ttl,
      };
    }
    // A short page that needs nothing else is a short page.
    if (scripts === 0) return text === '' ? { unread: 'refused' } : { page: noted(), ttl };
    const more = (await o.reader?.(finalUrl, o.signal)) ?? null;
    if (more !== null && withoutAddresses(more.text).length > size)
      return {
        page: {
          ...page,
          title: more.title || title,
          ...keptOf(visible(more.text)),
          via: 'reader:jina',
        },
        ttl,
      };
    if (payers) return { unread: 'paywall' };
    if (size < ENOUGH / 4) return { unread: 'needs_script' };
    return { page: noted(LITTLE), ttl };
  }

  async #notGone(key: CacheKey): Promise<void> {
    const kept = await this.#p.cache.get<Kept>(key);
    if (kept !== null && 'gone' in kept.value) this.#p.cache.forget(key);
  }

  /** A site that asked for rest gets it, whichever page is wanted; one page that is out of order rests alone. */
  #rest(own: CacheKey, end: URL, { status, headers }: Got): Rest {
    const { clock, cache } = this.#p;
    const now = clock.now();
    const usual = status === 429 ? REST.tooMany : status === 503 ? REST.closed : REST.broken;
    const ttl = Math.min(REST.most, Math.max(REST.least, retryAfter(headers, now) ?? usual));
    const value: Rest = { status, until: now + ttl };
    const keys = [
      ...(own.privateTo === null ? [] : [restOf(own)]),
      ...(status === 429 ? [siteRests(own.space, end.origin)] : []),
    ];
    for (const key of keys) cache.put(key, { value, labels: FROM_WEB, ttl });
    return value;
  }
}

const pageOf = (space: string, privateTo: string | null, url: string) =>
  ({ kind: 'fetch', space, privateTo, url }) satisfies CacheKey;
/** That one page is out of order is known to whoever has asked for it. */
const restOf = (own: CacheKey, url = own['url'] ?? null): CacheKey => ({ ...own, url, rest: true });
/** A site that has had enough has had enough of all of us, whoever asked last. */
const siteRests = (space: string, origin: string): CacheKey => ({
  ...pageOf(space, null, origin),
  rest: true,
});
const broken = ({ status, until }: Rest): XinuError =>
  no(
    'tool_failed',
    `the site answered with the error ${status}, so it is not asked again before ${new Date(until).toISOString()}`,
  );
/** Nobody is asked there before the time is over. */
class AtRest extends Error {
  readonly rest: Rest;
  constructor(rest: Rest) {
    super('the site rests');
    this.rest = rest;
  }
}
function resting(rest: Rest): Fetched {
  const reason = refusedBy(rest.status);
  if (reason === null) return { status: 'error', error: broken(rest) };
  return { status: 'not_read', reason, until: rest.until };
}
/** What is kept of a text, and a word on it when that is not all. */
const keptOf = (whole: string): Pick<Page, 'text' | 'note'> =>
  whole.length <= MOST_TEXT ? { text: whole } : { text: whole.slice(0, MOST_TEXT), note: CUT };
/** What the bot has to know of what it does not see. */
function notesOf({ hidden = 0, beside = 0, signIn, text }: Read): string[] {
  const left = [
    ...(hidden > MANY_HIDDEN ? [`about ${hidden} words that the page hides`] : []),
    ...(beside > MANY_BESIDE ? [`about ${beside} words beside the article`] : []),
  ];
  return [
    ...(signIn === true && text.length < SHORT ? ['this is a sign-in page'] : []),
    ...(left.length === 0 ? [] : [`Not shown: ${left.join(' and ')}`]),
  ];
}

const withoutAddresses = (text: string): string => text.replaceAll(/\]\([^()\s]*\)/g, ']');
/** Hardly a word stands outside the links: the menu of a page whose text is not there yet, or a list of links. */
export function isOnlyLinks(text: string): boolean {
  const outside = text.replaceAll(/\[[^[\]]*\]\([^()\s]*\)/g, ' ');
  const word = /[\p{L}\p{N}]+/gu;
  for (let n = 0; n < FEW_WORDS; n++) if (!word.test(outside)) return true;
  return false;
}

const essenceOf = (h: IncomingHttpHeaders): string =>
  (h['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
/** What a site calls so, or gives no name. What it is in truth is found out in the sandbox. */
const isSound = (h: IncomingHttpHeaders): boolean =>
  /^(?:(?:audio|video)\/|application\/(?:octet-stream|mp4|ogg)$|binary\/octet-stream$|$)/.test(essenceOf(h));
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
