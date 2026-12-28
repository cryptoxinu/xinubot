import type { FeedEntry, ReadFeed } from './read-feed.ts';
import { plain } from '../skills/find.ts';
import { type Told, comparer, pageOf, shortOf, speaksOf, wordsOfSubject } from './stories.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** So many entries of one feed are looked at, the newest, and their names and those of the ones before are kept. */
const LOOKED_AT = 120;
const KNOWN_NAMES = 480;
const NAME = 8;
/** An entry that is older than the last look by so much was no news then either: a site brings old ones back. */
const LATE_MS = 2 * DAY;
/** So long a story that was told is not told again by another site. */
const TOLD_MS = 7 * DAY;
const MOST_TOLD = 120;
const MOST_WAITING = 30;
/** What is kept of a title and of a summary, and the longest address that is kept at all. */
const [TITLE, SUMMARY, ADDRESS] = [160, 240, 600];
/** A site that cannot be read for so long is told once. */
const GONE_MS = 3 * DAY;
/** A feed without dates in which so many entries are all unknown was built anew. So was a shorter one with the old titles. */
const REBUILT = 5;
/** All of the state together, below the limit of the scheduler for one. */
const MOST_STATE = 55_000;

export interface Follow {
  subject: string;
  /** The addresses of the feeds. */
  reads: string[];
  /** One of them has to stand in an entry. Without them all entries count. */
  words?: string[];
  /** None of them may. */
  not?: string[];
  /** The hour at which the news of a day are told, together. Without it each is told at once. */
  at?: number;
}
export interface Story extends Told {
  /** The other sites that have it. */
  also: { feed: string; url?: string }[];
}
interface Known {
  /** Digests of the names of its entries, one after the other. */
  names: string;
  /** The last time that it was read, and since when it cannot be. */
  read?: number;
  bad?: number;
  /** That was said. */
  said?: true;
}
/** What is remembered from one look to the next. */
export interface FollowState {
  feeds: Record<string, Known>;
  /** What was told, and when. */
  told: (Story & { when: number })[];
  waits: Story[];
  /** The last day of which the news were told. */
  day?: string;
}
export interface Looked {
  state: FollowState;
  stories: Story[];
  /** Feeds that nobody could read for days, and since when. */
  gone: { feed: string; since: number }[];
}

const NOTHING: FollowState = { feeds: {}, told: [], waits: [] };
const digest = (name: string): string => shortOf(name).slice(0, NAME);
const namesIn = (kept: string): string[] => kept.match(new RegExp(`.{${NAME}}`, 'gs')) ?? [];

/** The newest of them. A feed without days has them on top. */
function newest(entries: readonly FeedEntry[]): FeedEntry[] {
  const isDated = entries.every((e) => e.at !== undefined);
  const all = isDated ? entries.toSorted((a, b) => (b.at ?? 0) - (a.at ?? 0)) : entries;
  return all.slice(0, LOOKED_AT);
}

/** What stands in a feed and did not at the last look, and what is known of it from now on. */
function newIn(feed: ReadFeed, was: Known | undefined): { fresh: FeedEntry[]; names: string } {
  const entries = newest(feed.entries);
  // Where many entries lead to one page, as to the front of the site, the page is the name of none of them.
  const pages = Map.groupBy(entries, (e) => (e.url === undefined ? '' : pageOf(e.url)));
  const known = new Set(namesIn(was?.names ?? ''));
  const last = was?.read;
  const seen = entries.map((e) => {
    const page = e.url === undefined ? '' : pageOf(e.url);
    const own = [
      ...(e.id === undefined ? [] : [digest(`id ${e.id}`)]),
      ...(page === '' || (pages.get(page)?.length ?? 0) > 1 ? [] : [digest(`page ${page}`)]),
    ];
    const title = digest(`title ${plain(e.title)}`);
    const isOld = last === undefined || (e.at !== undefined && e.at < last - LATE_MS);
    // A site that gives all its entries new names and addresses keeps their titles. One title each morning is news.
    const hasTitle = known.has(title);
    const isAgain = hasTitle && (own.length === 0 || (e.at !== undefined && e.at <= (last ?? 0)));
    const isNew = !isOld && !isAgain && !own.some((n) => known.has(n));
    return { e, names: [...own, title], isNew, hasTitle };
  });
  const isRebuilt =
    known.size > 0 &&
    seen.every((s) => s.isNew && s.e.at === undefined) &&
    (seen.length >= REBUILT || seen.every((s) => s.hasTitle));
  const names = [...new Set([...seen.flatMap((s) => s.names), ...known])].slice(0, KNOWN_NAMES).join('');
  return { fresh: isRebuilt ? [] : seen.flatMap((s) => (s.isNew ? [s.e] : [])), names };
}

/** What is told of one entry. */
const toldOf = (feed: string, e: FeedEntry, now: number): Told => ({
  ...{ feed, title: e.title.slice(0, TITLE).toWellFormed() },
  summary: e.summary.slice(0, SUMMARY).toWellFormed(),
  ...(e.url === undefined || e.url.length > ADDRESS ? {} : { url: e.url }),
  // A site whose clock is wrong has no news of tomorrow.
  at: Math.min(e.at ?? now, now),
});

/**
 * One look at all feeds: which stories are new, each once however many sites have it. `read` holds null for a feed that
 * could not be read. `day` is the last one of which the hour in `at` has come, so that a look that comes late, even after
 * midnight, tells what the one before it would have told. `isAsked`: the owner wants to have now what there is.
 */
export function look(
  f: Follow,
  before: FollowState | null,
  read: ReadonlyMap<string, ReadFeed | null>,
  at: { now: number; day: string | null; isAsked: boolean },
): Looked {
  const { now } = at;
  const was = before ?? NOTHING;
  const { isSame } = comparer(wordsOfSubject([f.subject, ...(f.words ?? [])]));
  const told = was.told.filter((t) => t.when > now - TOLD_MS);
  const waits = structuredClone(was.waits);
  const feeds: Record<string, Known> = {};
  const found: Told[] = [];
  for (const [feed, got] of read) {
    const key = shortOf(feed);
    const known = was.feeds[key];
    if (got === null) {
      feeds[key] = { ...(known ?? { names: '' }), bad: known?.bad ?? now };
      continue;
    }
    const { fresh, names } = newIn(got, known);
    feeds[key] = { names, read: now };
    found.push(...fresh.map((e) => toldOf(feed, e, now)));
  }
  for (const one of found.toSorted((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    const text = `${one.title} ${one.summary}`;
    if (f.words !== undefined && !speaksOf(text, f.words)) continue;
    if (f.not !== undefined && speaksOf(text, f.not)) continue;
    if (told.some((t) => isSame(t, one))) continue;
    const same = waits.find((w) => isSame(w, one));
    if (same === undefined) waits.push({ ...one, also: [] });
    else if (same.feed !== one.feed && !same.also.some((x) => x.feed === one.feed))
      same.also.push({ feed: one.feed, ...(one.url === undefined ? {} : { url: one.url }) });
  }
  const last = at.day ?? was.day;
  // Whose first look is behind that hour has nothing to hear of that day.
  const isDue =
    at.isAsked || f.at === undefined || (was.day !== undefined && last !== undefined && last > was.day);
  const day = at.isAsked ? (was.day ?? last) : was.day === undefined || isDue ? last : was.day;
  const gone = isDue
    ? [...read.keys()].flatMap((feed) => {
        const k = feeds[shortOf(feed)];
        if (k?.bad === undefined || k.said === true || k.bad > now - GONE_MS) return [];
        k.said = true;
        return [{ feed, since: k.bad }];
      })
    : [];
  const stories = isDue ? waits : [];
  const state: FollowState = {
    feeds,
    told: [...told, ...stories.map((s) => ({ ...s, also: [], when: now }))].slice(-MOST_TOLD),
    waits: isDue ? [] : waits.slice(-MOST_WAITING),
    ...(day === undefined ? {} : { day }),
  };
  return { state: fitted(state), stories, gone };
}

/** What was told longest ago is forgotten first, and what waits is not. */
function fitted(s: FollowState): FollowState {
  const sizeOf = (x: unknown): number => Buffer.byteLength(JSON.stringify(x));
  let over = sizeOf(s) - MOST_STATE;
  const told = [...s.told];
  while (over > 0 && told.length > 0) over -= sizeOf(told.shift()) + 1;
  const waits = [...s.waits];
  while (over > 0 && waits.length > 0) over -= sizeOf(waits.shift()) + 1;
  return { ...s, told, waits };
}
