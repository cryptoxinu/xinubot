import type { JsonObject } from '@xinu/proto';
import { ownerZone } from '../engine/zone.ts';
import { lastDayAt } from '../scheduler/cron.ts';
import { zoneOf } from '../scheduler/missed.ts';
import { XinuError } from '../errors.ts';
import { type JobInput, type JobOutput, isByHand, registerJob } from '../scheduler/registries.ts';
import { findAutomation } from '../scheduler/rows.ts';
import type { Store } from '../store/index.ts';
import type { FetchPage } from '../tools/web/fetch-tool.ts';
import { openable } from '../web/fetch/pipeline.ts';
import { FROM_WEB } from '../web/results.ts';
import { type Follow, type FollowState, type Looked, type Story, look, toAsk } from './follow.ts';
import { type ReadFeed, readFeed } from './read-feed.ts';

export const NEWS_JOB = 'news';
const MOST_FEEDS = 8;
const MOST_WORDS = 20;
const SUBJECT = 80;
/** Work of one moment on the same feed asks its site once. */
const READ_AGE_MS = 60_000;
/** The card is short. The rest is counted. */
const MOST_SHOWN = 10;
const MOST_ALSO = 2;

export interface NewsParts {
  store: () => Pick<Store, 'readTx'>;
  /** Null: this build reads no pages. */
  fetchPage: () => FetchPage | null;
  /** Whether this Mac has any network now. Without one no site is at fault. */
  isOffline: () => boolean;
}

/** In `wire`. Follows feeds on a subject and tells what is new, with code alone (W41). */
export function registerNewsJob(p: NewsParts): void {
  registerJob(NEWS_JOB, (i, params, signal) => run(p, i, params as unknown as Follow, signal), {
    check,
    // It reads the addresses in `reads` and nothing else, and those are asked about like the ones of a script.
    effectOf: () => 'free',
    // Whatever its trigger says, it looks at the hour at which the owner wants to hear of it.
    hours: ({ at }) => (isHour(at) ? [at] : []),
    describe(given) {
      const { subject, reads, words, not, at } = given as unknown as Follow;
      return [
        { text: 'Reads ' },
        { name: reads.map(siteOf).join(', ') },
        { text: ' and tells you what is new on ' },
        { name: subject },
        ...(words === undefined ? [] : [{ text: ', when it speaks of ' }, { name: words.join(', ') }]),
        ...(not === undefined ? [] : [{ text: ', and not of ' }, { name: not.join(', ') }]),
        { text: at === undefined ? '' : `, once a day at ${at}:00` },
      ];
    },
  });
}

const isHour = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 23;
function check(params: JsonObject): void {
  const { subject, reads, words, not, at, ...rest } = params;
  const wrong = (what: string, field: string): never => {
    throw new XinuError('invalid_argument', what, { field: `job.params.${field}` });
  };
  const isText = (v: unknown, most: number): boolean =>
    typeof v === 'string' && v.trim() !== '' && v.length <= most;
  const isList = (v: unknown, most: number): v is string[] =>
    Array.isArray(v) && v.length > 0 && v.length <= most && v.every((x) => isText(x, SUBJECT));
  if (!isText(subject, SUBJECT)) wrong(`say in at most ${SUBJECT} characters what it is about`, 'subject');
  if (!Array.isArray(reads) || reads.length === 0 || reads.length > MOST_FEEDS)
    return wrong(`give 1 to ${MOST_FEEDS} addresses of feeds, as feeds.find gives them`, 'reads');
  for (const url of reads) openable(typeof url === 'string' ? url : '');
  if (new Set(reads).size < reads.length) wrong('each feed stands there once', 'reads');
  if (words !== undefined && !isList(words, MOST_WORDS)) wrong('give 1 to 20 short phrases', 'words');
  if (not !== undefined && !isList(not, MOST_WORDS)) wrong('give 1 to 20 short phrases', 'not');
  if (at !== undefined && !isHour(at)) wrong('the hour is a whole number from 0 to 23', 'at');
  const [strange] = Object.keys(rest);
  if (strange !== undefined) wrong('it takes subject, reads, words, not and at', strange);
}

async function run(p: NewsParts, i: JobInput, f: Follow, signal: AbortSignal): Promise<JobOutput> {
  const fetch = p.fetchPage();
  if (fetch === null) throw new XinuError('unsupported', 'no page can be read now', { reason: 'web_off' });
  const by = { bot: i.bot, slug: i.automation };
  const at = p.store().readTx((r) => ({ space: findAutomation(r, by)?.space, zone: ownerZone(r) }));
  const { space } = at;
  if (space === undefined) throw new XinuError('not_found', 'this automation is gone');
  const before = i.state as FollowState | null;
  const isAsked = isByHand(i.key);
  const read = new Map(
    await Promise.all(
      toAsk(f, before, { now: i.now, isAsked }).map(async (url): Promise<[string, ReadFeed | null]> => {
        const page = await fetch(space, url, by, signal, READ_AGE_MS, { whole: true });
        return [url, page.status === 'ok' ? feedOf(page.text, page.finalUrl) : null];
      }),
    ),
  );
  // Nothing was seen, so nothing is remembered: not even that a site was silent.
  if (p.isOffline() && [...read.values()].every((x) => x === null)) return { result: 'nothing' };
  const found = look(f, before, read, { now: i.now, day: dayOf(f, i, at.zone), isAsked });
  const state = found.state as unknown as JsonObject;
  const text = wordsFor(f, found, at.zone);
  return text === '' ? { result: 'nothing', state } : { result: 'report', text, state, labels: FROM_WEB };
}
/** The last day of its trigger of which the hour in `at` has come: on any day, where no clock starts it. */
function dayOf({ at }: Follow, { trigger, now }: JobInput, zone: string): string | null {
  if (at === undefined) return null;
  return trigger.kind === 'cron'
    ? lastDayAt(trigger.expr, zoneOf(trigger, zone), at, now, trigger)
    : lastDayAt('0 * * * *', zone, at, now);
}
/** Null for a page that is no feed any more. */
function feedOf(text: string, url: string): ReadFeed | null {
  try {
    return readFeed(text, url);
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}

const siteOf = (url: string): string => (URL.parse(url)?.hostname ?? url).replace(/^www\./, '');
/** The words of a stranger as they are: nothing in them makes a link, a heading or a picture. */
const plainly = (s: string): string => s.replaceAll(/[\\`*_[\]()<>#!|~&]/g, '\\$&');
const linkOf = (words: string, url: string | undefined): string =>
  url === undefined
    ? plainly(words)
    : `[${plainly(words)}](${url.replaceAll(/[()<>\s\\]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)})`;

/** One line for each story: its title as a link, the site that has it, and the others. */
function lineOf(s: Story): string {
  const also = s.also.slice(0, MOST_ALSO).map((x) => linkOf(siteOf(x.url ?? x.feed), x.url));
  const more = s.also.length - also.length;
  const rest = also.length === 0 ? '' : `, also ${also.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return `- ${linkOf(s.title, s.url)} · ${plainly(siteOf(s.url ?? s.feed))}${rest}`;
}
/** Empty when there is nothing to say. */
function wordsFor(f: Follow, { stories, more, gone }: Looked, zone: string): string {
  // What most sites have comes first, and then what is newest.
  const all = stories.toSorted((a, b) => b.also.length - a.also.length || (b.at ?? 0) - (a.at ?? 0));
  const shown = all.slice(0, MOST_SHOWN);
  const left = all.length - shown.length + more;
  const news =
    shown.length === 0
      ? []
      : [
          `**New on ${plainly(f.subject)}**`,
          shown.map(lineOf).join('\n'),
          ...(left === 0 ? [] : [`And ${left} more.`]),
        ];
  const day = (at: number): string =>
    new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: zone });
  const lost = gone.map(
    ({ feed, since }) =>
      `${plainly(siteOf(feed))} could not be read since ${day(since)}. I keep trying. Ask me for another source on ${plainly(f.subject)} if you want one.`,
  );
  return [...news, ...lost].join('\n\n');
}
