import type { JsonObject } from '@xinu/proto';
import { audienceOfRun } from '../../engine/automation-visibility.ts';
import { Quoted, XinuError } from '../../errors.ts';
import { type FeedEntry, type ReadFeed, readFeed } from '../../news/read-feed.ts';
import { type Link, type ReadStep, addressesIn } from '../../web/address-record.ts';
import { type FetchOrder, type Fetched, openable } from '../../web/fetch/pipeline.ts';
import { factsIn, webResult } from '../../web/results.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../types.ts';
import { bounded } from './fetch-tool.ts';
import { type OpeningParts, opening } from './opening.ts';

export const FEEDS_TOOL = 'feeds';
/** A site that was looked at a moment ago is not asked again. */
const READ_AGE_MS = 10 * 60_000;
const TIMEOUT_MS = 100_000;
/** So many of those that a page names are read, and so many are shown. */
const MOST_NAMED = 6;
const MOST_FOUND = 4;
const MOST_TITLES = 6;
/** Where a feed usually lies, below the page and below the front of the site. */
const USUAL = ['feed', 'rss.xml', 'atom.xml', 'feed.xml', 'index.xml', 'rss', 'feed.json'];
const USUAL_ON_SITE = ['blog/feed', 'news/feed'];
/** So many of them at a time: the first that is there ends the search. */
const AT_ONCE = 3;

interface Feed extends ReadFeed {
  url: string;
}
type Opened = Extract<Fetched, { status: 'ok' }>['page'];

/** Finds the feeds of a site: by the links of its page, and else at the usual addresses (W41). */
export function feedsTool(p: OpeningParts): Tool {
  const { factsOf, mayGoFor } = opening(p);

  return {
    name: FEEDS_TOOL,
    description:
      'Find the news feed (RSS, Atom, JSON Feed) of a site, blog or publication, to follow it: give the address of any of its pages. Gives the address of each feed with its newest titles. To be told of what is new, make an automation with the job `news`: see schedule.guide.',
    localSummary: 'Find the RSS or Atom feed of a site or blog, to follow its news.',
    load: 'deferred',
    operations: {
      find: {
        ...{ effect: 'read', labels: { readsPrivate: false, returnsUntrusted: true } },
        timeoutMs: TIMEOUT_MS,
        schema: {
          type: 'object',
          properties: { url: { type: 'string', maxLength: 2048 } },
          required: ['url'],
          additionalProperties: false,
        },
      },
    },
    summary: () => 'Looking for the feed of a site',
    facts: (_op, args, ctx): Promise<ActionFacts> =>
      factsOf((args as { url: string }).url, ctx, { isAlone: true }),

    async run(_op, args, ctx): Promise<ToolResult> {
      const { url } = args as { url: string };
      const mayGo = mayGoFor(ctx);
      const open = opener(p, ctx, mayGo);
      const start = await open(url);
      if (start.status !== 'ok') return notOpened(url, start);
      const reached = [{ url, came: { is: 'done' as const } }];
      const { page } = start;
      const own = feedIn(url, page);
      const found = own === null ? await feedsOf(page, open, (next) => mayGo?.(next)) : [own];
      return { ...shown(found), reached };
    },
  };
}

type Open = (url: string) => Promise<Fetched>;
const opener = (p: OpeningParts, ctx: ToolContext, mayGo: FetchOrder['mayGo']): Open => {
  const audience = p.store().readTx((r) => audienceOfRun(r, ctx.runId));
  return (url) =>
    p.pages.open({
      ...{ space: ctx.space, url, audience, runId: ctx.runId, signal: ctx.signal, maxAgeMs: READ_AGE_MS },
      ...(mayGo === undefined ? {} : { mayGo }),
    });
};

/** Null for a page that is none. */
function feedIn(url: string, { text, finalUrl }: Opened): Feed | null {
  try {
    return { url, ...readFeed(text, finalUrl) };
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}

/** `mayGo`: an address that a page names is the choice of its site, as one that it sends on to, and is asked about so. */
async function feedsOf(page: Opened, open: Open, mayGo: (next: URL) => void): Promise<Feed[]> {
  const isOpen = (url: string): boolean => {
    try {
      mayGo(openable(url));
      return true;
    } catch (e) {
      if (e instanceof XinuError || e instanceof Quoted) return false;
      throw e;
    }
  };
  const look = async (urls: readonly string[]): Promise<Feed[]> => {
    const read = await Promise.all(
      urls.filter(isOpen).map(async (url) => {
        const got = await open(url);
        return got.status === 'ok' ? feedIn(url, got.page) : null;
      }),
    );
    return read.filter((f) => f !== null);
  };
  const named = await look((page.feeds ?? []).slice(0, MOST_NAMED));
  if (named.length > 0) return eachOnce(named).slice(0, MOST_FOUND);
  const usual = usualOf(page.finalUrl);
  for (let i = 0; i < usual.length; i += AT_ONCE) {
    const [first] = await look(usual.slice(i, i + AT_ONCE));
    if (first !== undefined) return [first];
  }
  return [];
}

/** Of the page's own folder first: a site can have a feed for each part. */
export function usualOf(url: string): string[] {
  const { origin, pathname } = new URL(url);
  const [part] = pathname.split('/').filter((x) => x !== '' && !x.includes('.'));
  const at = (folder: string, names: readonly string[]): string[] =>
    names.map((n) => `${origin}${folder}${n}`);
  return [
    ...new Set([
      ...(part === undefined ? [] : at(`/${part}/`, USUAL.slice(0, 3))),
      ...at('/', [...USUAL, ...USUAL_ON_SITE]),
    ]),
  ];
}

/** A site often gives the same feed in two forms. */
const eachOnce = (feeds: readonly Feed[]): Feed[] =>
  [
    ...new Map(feeds.toReversed().map((f) => [JSON.stringify(f.entries.map((e) => e.title)), f])).values(),
  ].toReversed();

const NONE_FOUND =
  'This site names no feed, and none lies at the usual addresses. Try the page of its blog or its news, take another site that reports on it, or watch the page itself with an `event_source` (schedule.guide).';
function shown(found: readonly Feed[]): ToolResult {
  const texts: string[] = [];
  const feeds = found.map((f): JsonObject => {
    const days = f.entries.flatMap((e) => (e.at === undefined ? [] : [e.at]));
    if (f.entries.length > 0) texts.push(bounded(f.url, latest(f.entries).map(lineOf).join('\n')));
    return {
      ...{ url: f.url, title: f.title, entries: f.entries.length },
      ...(days.length === 0 ? {} : { newest: new Date(Math.max(...days)).toISOString() }),
      ...(f.entries.length === 0 ? {} : { block: texts.length }),
    };
  });
  return webResult(feeds.length === 0 ? { feeds, note: NONE_FOUND } : { feeds }, texts);
}
const latest = (entries: readonly FeedEntry[]): FeedEntry[] =>
  entries.toSorted((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MOST_TITLES);
const lineOf = (e: FeedEntry): string =>
  [e.at === undefined ? '' : new Date(e.at).toISOString().slice(0, 10), e.title, e.url ?? '']
    .filter((x) => x !== '')
    .join(' · ');

function notOpened(url: string, got: Exclude<Fetched, { status: 'ok' }>): ToolResult {
  const why =
    got.status === 'error'
      ? { code: got.error.code, message: got.error.message }
      : { code: 'not_read', message: `the site does not give this page to a program (${got.reason})` };
  const code = got.status === 'error' ? got.error.code : 'unsupported';
  return {
    ...webResult({ feeds: [], error: { url, ...why } }),
    reached: [{ url, came: { is: 'failed', code } }],
  };
}

/** The addresses of the feeds that were found, and of what stands in them. */
export const feedLinks = ({ result }: ReadStep): Link[] => {
  const { feeds } = factsIn(result);
  return (Array.isArray(feeds) ? feeds : []).flatMap((x) => {
    if (typeof x !== 'object' || x === null || Array.isArray(x) || typeof x['url'] !== 'string') return [];
    const { url, block } = x;
    const from = openable(url).origin;
    const text = typeof block === 'number' ? result.content[block] : undefined;
    const inside = text?.type === 'text' ? addressesIn(text.text) : [];
    return [...new Set([url, ...inside])].map((one) => ({ url: one, from }));
  });
};
