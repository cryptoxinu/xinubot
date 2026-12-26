import { Quoted, XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { listedIn } from '../web/registry.ts';
import {
  type Found,
  NotAsked,
  type Question,
  type Rung,
  type SearchResult,
  type Skip,
  SourceFailure,
  type XPost,
} from '../web/types.ts';
import type { Dom } from './page/dom.ts';
import type { Browser } from './service.ts';
import type { OpenTab, PageView } from './tabs.ts';
import type { TabAs } from './types.ts';

const PAGES = {
  web: { name: 'browser-duckduckgo', url: 'https://duckduckgo.com/?q=' },
  x: { name: 'browser-x', url: 'https://x.com/search?f=live&q=' },
} as const;
/** Until then what a search page loads by itself may still come. */
const COMES_MS = 6000;
const STEP_MS = 500;
const BUSY: Skip = { skip: 'the browser is busy' };

interface RawHit {
  url: string;
  title: string;
  text: string;
  at: string;
}
/**
 * Runs in the page. A result is a link with a heading's worth of words that leads to another site, and the words around
 * it. The marks of one search page may change; this reads any of them.
 */
export function readHits(kind: string): RawHit[] {
  const list = (e: { querySelectorAll(s: string): ArrayLike<Dom> }, s: string): Dom[] =>
    Array.prototype.slice.call(e.querySelectorAll(s)) as Dom[];
  const plain = (s: string | null | undefined, n: number): string =>
    (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  if (kind === 'x')
    return list(document, 'article').flatMap((a) => {
      const time = list(a, 'time')[0];
      const href = time?.closest('a')?.href;
      const text = list(a, '[data-testid=tweetText], [lang]')[0];
      if (typeof href !== 'string' || text === undefined) return [];
      const at = time?.getAttribute('datetime') ?? '';
      return [{ url: href, title: '', text: plain(text.innerText, 4000), at }];
    });
  const own = document.location.origin;
  const seen = new Set<string>();
  return list(document, 'h2 a[href], h3 a[href], a[href] h2, a[href] h3, a[data-testid*=title]').flatMap(
    (e) => {
      const a = e.closest('a');
      const url = typeof a?.href === 'string' ? a.href : '';
      const title = plain(a?.innerText, 300);
      if (!/^https?:/.test(url) || url.startsWith(own) || title === '' || seen.has(url)) return [];
      seen.add(url);
      const box = a?.closest('article, li, [data-testid=result], .result') ?? null;
      // What an advertiser paid for is no answer.
      if (box !== null && list(box, '[data-testid*=ad], .badge--ad').length > 0) return [];
      const around = plain(box?.innerText, 1000).replace(title, '').trim();
      return [{ url, title, text: around.slice(0, 500), at: '' }];
    },
  );
}

const foundIn = (kind: 'web' | 'x', hits: readonly RawHit[], provider: string, most: number): Found =>
  kind === 'x'
    ? hits.slice(0, most).flatMap((h): XPost[] => {
        const author = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(\w{1,15})\/status\/\d+/.exec(h.url)?.[1];
        return author === undefined
          ? []
          : [{ url: h.url, author, text: h.text, ...(h.at === '' ? {} : { at: h.at }) }];
      })
    : hits
        .filter((h) => URL.parse(h.url)?.protocol === 'https:')
        .slice(0, most)
        .map((h, i): SearchResult => ({
          url: h.url,
          title: h.title,
          snippet: h.text,
          provider,
          rank: i + 1,
        }));

export interface RungParts {
  browser: Browser;
  store(): Store;
  /** The question is then asked in no public place (rule 41). */
  refuse(runId: string, account: string, query: string, reason: string): void;
}
interface Place {
  as: TabAs;
  url: string;
  provider: string;
}

/** For the list of tries, and for the owner: what a page has said stands in neither. */
export function ownWords(e: XinuError): string {
  if (!(e instanceof Quoted)) return e.message;
  return e.code === 'policy_blocked'
    ? 'it led to an address that may not be opened'
    : 'its page could not be read';
}
/** Asks one search page. The address is made by code from the question that the ladder has checked and cut (rule 28). */
async function ask(p: RungParts, q: Question, at: Place, leaving: () => void): Promise<Found> {
  const { browser } = p;
  let tab: OpenTab;
  try {
    // Nobody waits in the line for a search: there are other ways to ask.
    const w = { runId: q.runId, space: q.space, as: at.as };
    tab = await browser.take(w, { wait: false, signal: q.opts.signal });
  } catch (e) {
    throw new NotAsked(e instanceof XinuError && e.code !== 'lease_limit' ? { skip: e.message } : BUSY);
  }
  try {
    leaving();
    const seen = await browser.visit(tab, at.url, { signal: q.opts.signal });
    if (seen.challenge !== undefined) throw new SourceFailure(null, 'it asks whether a person is there');
    if (seen.refusal !== undefined)
      throw new SourceFailure(null, `it answered ${seen.refusal.status ?? 'that it gets too many requests'}`);
    const read = async (page: PageView): Promise<RawHit[]> => {
      const { page: chrome } = page;
      for (let left = COMES_MS; ; left -= STEP_MS) {
        const hits = await chrome.evaluate(readHits, q.kind);
        if (hits.length > 0 || left <= 0) return hits;
        await page.pause(STEP_MS);
      }
    };
    const hits = await browser.readBy(tab, read, q.opts.signal);
    const none = 'nothing that looks like a result was on its page';
    if (hits.length === 0) throw new SourceFailure(null, none);
    return foundIn(q.kind, hits, at.provider, q.opts.maxResults);
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
    const why = ownWords(e);
    if (at.as !== 'public' && ['needs_sign_in', 'policy_blocked'].includes(e.code))
      p.refuse(q.runId, at.as.account, q.query, why);
    throw new SourceFailure(null, why);
  } finally {
    await browser.drop(tab);
  }
}
/** What this question adds of its own: names and days, in the words that the search of X knows. */
function termsOf(q: Question): string {
  const { from = [], since, until } = q.opts.x ?? {};
  const names = from.length === 0 ? [] : [`(${from.map((n) => `from:${n}`).join(' OR ')})`];
  const days = [since === undefined ? '' : `since:${since}`, until === undefined ? '' : `until:${until}`];
  return [q.query, ...names, ...days].filter((x) => x !== '').join(' ');
}

/** Rung 5: a public search page that the owner has listed. */
const publicPage = (p: RungParts, kind: 'web' | 'x'): Rung => ({
  ...{ n: 5, name: PAGES[kind].name },
  offers: (q) =>
    q.kind === kind &&
    p.browser.running.why === null &&
    listedIn(p.store(), q.space, PAGES[kind].name, 'search') !== null,
  attempt: (q, leaving) => {
    const { url, name } = PAGES[kind];
    const at = { as: 'public' as const, url: `${url}${encodeURIComponent(termsOf(q))}`, provider: name };
    return ask(p, q, at, leaving);
  },
});

/** Rung 6: the search of a site where the owner is signed in, when this bot may use it. */
const signedInPage = (p: RungParts, kind: 'web' | 'x'): Rung => {
  const siteFor = (q: Question) => p.browser.sites.thatSearch({ runId: q.runId, space: q.space, kind })[0];
  return {
    ...{ n: 6, name: `browser-account-${kind}` },
    offers: (q) => q.kind === kind && p.browser.running.why === null && siteFor(q) !== undefined,
    accountFor: (q) => siteFor(q)?.account ?? null,
    attempt: (q, leaving) => {
      const site = siteFor(q);
      if (site?.searchUrl == null) throw new NotAsked({ skip: 'no site for it' });
      const { account, searchUrl, label } = site;
      const words = encodeURIComponent(termsOf(q));
      const url = searchUrl.includes('{q}') ? searchUrl.replaceAll('{q}', words) : `${searchUrl}${words}`;
      return ask(p, q, { as: { account }, url, provider: label }, leaving);
    },
  };
};

export const browserRungs = (p: RungParts): Rung[] =>
  (['web', 'x'] as const).flatMap((kind) => [publicPage(p, kind), signedInPage(p, kind)]);
