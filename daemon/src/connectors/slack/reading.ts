import type { Account, Credentials } from '../../connections/types.ts';
import { listIn, objectIn, textIn } from '../shared/api-reader.ts';
import { type ReadOptions, SlackBusy } from './api.ts';
import { LONGEST_MS, type Outcome, type Window, isIn } from './coverage.ts';
import { type SlackConnector, type WatchRead, isSaid } from './index.ts';
import {
  type Conversation,
  type GapWhy,
  type RawMessage,
  type Read,
  compareTs,
  isTs,
  newestOf,
  oldestOf,
  tsAt,
} from './types.ts';

// What is new in one conversation: messages that stand in it, and replies in threads that began in the last 14 days. A
// reply counts by its own time. Slack says of the start of a thread when its newest reply came, and nothing says it of a
// thread that is older, so without a socket those stay unread, and whoever asks is told so. Where more was written than is
// read at once, what is covered ends before that, and what was not looked at is given beside it.

const PAGE = 200;

export interface News extends Outcome {
  /** Oldest first, those of the owner among them, each once. */
  messages: Read[];
  /** Of each thread with something new, by its first message: all of it. */
  threads: Map<string, Read[]>;
  /** Where that which was read begins. Later than the window does: more was new than could be read. */
  from: string;
  /** Threads that began before this were not looked at, though they may have new replies. Null: each was. */
  threadsFrom: string | null;
}
export interface HowFar {
  now: number;
  /** So many pages are read for what is new. */
  pages: number;
  /** So many for the starts of threads, which may be older. */
  back: number;
  mostWaitMs?: number;
}

const timesOf = (raw: readonly RawMessage[]): string[] =>
  raw.flatMap((m) => [textIn(m, 'ts'), textIn(m, 'latest_reply')].filter(isTs));

/** The head is Slack's time on the first page, before anything can arrive between pages. */
async function historyOf(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  of: Conversation,
  { window, watch, ...how }: { window: Window; watch?: WatchRead } & HowFar,
): Promise<{ raw: RawMessage[]; head: string; from: string; threadsFrom: string | null }> {
  const { afterTs, untilTs } = window;
  const wait = how.mostWaitMs === undefined ? {} : { mostWaitMs: how.mostWaitMs };
  const floor = tsAt(how.now - LONGEST_MS);
  const oldest = compareTs(afterTs, floor) < 0 ? afterTs : floor;
  const raw: RawMessage[] = [];
  let [cursor, back] = ['', untilTs ?? tsAt(how.now)];
  let isWhole: boolean;
  let ceiling = untilTs;
  let head = afterTs;
  for (let n = 1; ; n += 1) {
    const query = {
      ...{ channel: of.id, oldest, limit: PAGE, inclusive: 'true' },
      ...(ceiling === null ? {} : { latest: ceiling }),
      ...(cursor === '' ? {} : { cursor }),
    };
    const ask = (o: ReadOptions = {}) =>
      slack.api.read(c, a.id, 'conversations.history', query, { ...wait, ...o });
    const page = await (watch === undefined ? ask() : watch(of.id, ask));
    const got = listIn(page, 'messages').filter((m) => isTs(textIn(m, 'ts')));
    if (n === 1) {
      head = timesOf(got).reduce(newestOf, afterTs);
      ceiling ??= head;
    }
    raw.push(...got);
    const next = textIn(objectIn(page, 'response_metadata'), 'next_cursor');
    const last = got.at(-1);
    if (last !== undefined) back = textIn(last, 'ts');
    isWhole = next === '' || next === cursor;
    const isBehind = compareTs(back, afterTs) <= 0;
    if (isWhole || n >= (isBehind ? how.back : how.pages)) break;
    cursor = next;
  }
  const threadsFrom = isWhole || compareTs(back, floor) <= 0 ? null : back;
  // The last one that was read is told again with the rest that lies before it, so it counts there alone.
  const from = isWhole || compareTs(back, afterTs) <= 0 ? afterTs : back;
  return { raw, head, from, threadsFrom };
}

export async function newsOf(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  of: Conversation,
  { window, ...how }: { window: Window } & HowFar,
): Promise<News> {
  const { afterTs, untilTs } = window;
  let history = await historyOf(slack, c, a, of, { window, ...how });
  const { head } = history;
  let upto = untilTs ?? head;
  // An older root can reveal a newer reply. Before crossing that interval, revisit the
  // earlier pages too: a previously quiet root may have received its first reply.
  if (untilTs === null) {
    const latest = timesOf(history.raw).reduce(newestOf, head);
    if (compareTs(latest, head) > 0) {
      const again = await historyOf(slack, c, a, of, { ...how, window: { afterTs, untilTs: latest } });
      // A post arrived after the first look. Leave it and any later replies for next time.
      if (!again.raw.some((m) => compareTs(textIn(m, 'ts'), head) > 0)) {
        history = again;
        upto = latest;
      }
    }
  }
  const { raw, from, threadsFrom } = history;
  const wait = how.mostWaitMs === undefined ? {} : { mostWaitMs: how.mostWaitMs };
  const began: { ts: string; all: Read[] }[] = [];
  let end = upto;
  for (const m of raw) {
    const [ts, latest] = [textIn(m, 'ts'), textIn(m, 'latest_reply')];
    if (!isTs(latest) || compareTs(latest, from) <= 0) continue;
    const { all, upTo } = await slack.threadSince(c, a, of, ts, from, wait);
    // What was not read of one thread is read the next time, with everything that came as late as that.
    if (upTo !== null && compareTs(upTo, end) < 0) end = upTo;
    began.push({ ts, all });
  }
  const range = { afterTs: from, untilTs: end };
  const isNew = (ts: string): boolean => isIn(ts, range);

  const fresh = await slack.read(
    ...([c, a, of] as const),
    raw.filter((m) => isSaid(m) && isNew(textIn(m, 'ts'))),
    wait,
  );
  const found = new Map(fresh.map((m) => [m.ts, m]));
  const threads = new Map<string, Read[]>();
  for (const { ts, all } of began) {
    const news = all.filter((x) => x.ts !== ts && isNew(x.ts));
    if (news.length > 0 || isNew(ts))
      threads.set(
        ts,
        all.filter((x) => compareTs(x.ts, end) <= 0),
      );
    for (const x of news) found.set(x.ts, x);
  }
  return {
    ...{ window, threads, from, threadsFrom },
    messages: [...found.values()].sort((x, y) => compareTs(x.ts, y.ts)),
    covered: compareTs(end, from) > 0 ? range : null,
    gaps: [
      ...gapOf(afterTs, from, 'limit'),
      ...gapOf(end, upto, 'limit'),
      ...(threadsFrom === null ? [] : gapOf(from, end, 'old_thread')),
    ],
  };
}
const gapOf = (afterTs: string, untilTs: string, why: GapWhy): News['gaps'] =>
  compareTs(untilTs, afterTs) > 0 ? [{ afterTs, untilTs, why }] : [];

/** Posts and replies advance independently. A reply may predate the oldest post in a burst,
 * or be newer than the whole first page. Neither is a safe position for the other stream. */
export type ReplyPlace = {
  since: string;
  /** A thread already read beyond the common position need not be read twice. */
  ahead?: Record<string, string>;
  round?: { before: string; next: string; inclusive?: true };
};

export async function watchNews(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  of: Conversation,
  how: { window: Window; replies: ReplyPlace | undefined; watch: WatchRead } & HowFar,
): Promise<{ messages: Read[]; from: string; place: string; replies?: ReplyPlace }> {
  const { window, replies } = how;
  const { raw, head, from, threadsFrom } = await historyOf(slack, c, a, of, how);
  const place = raw.map((m) => textIn(m, 'ts')).reduce(newestOf, window.afterTs);
  const posts = raw.filter((m) => isSaid(m) && compareTs(textIn(m, 'ts'), from) > 0);
  const messages = await slack.read(c, a, of, posts);
  // A pending slice only fills a hole in posts. The independent round already visits its roots.
  if (window.untilTs !== null) return { messages, from, place };
  const known = replies ?? { since: window.afterTs };
  // Finish an interrupted round in olderReplies before busy recent threads can take
  // another minute's allowance. Posts keep their own place in the meantime.
  if (known.round !== undefined) return { messages, from, place, replies: known };
  const next = Object.values(known.ahead ?? {}).reduce(newestOf, newestOf(head, known.since));
  const got = await repliesIn(slack, c, a, of, raw, known, next, threadsFrom, how.watch);
  return { messages: [...messages, ...got.replies], from, place, replies: got.place };
}

export async function olderReplies(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  of: Conversation,
  known: ReplyPlace & { round: NonNullable<ReplyPlace['round']> },
  now: number,
  watch: WatchRead,
): Promise<{ replies: Read[]; place: ReplyPlace }> {
  const { before, next } = known.round;
  const query = {
    ...{ channel: of.id, latest: before, oldest: tsAt(now - LONGEST_MS), limit: PAGE },
    ...(known.round.inclusive ? { inclusive: 'true' } : {}),
  };
  const page = await watch(of.id, (o) => slack.api.read(c, a.id, 'conversations.history', query, o));
  const starts = listIn(page, 'messages').filter((m) => isTs(textIn(m, 'ts')));
  const last = starts.at(-1);
  const hasMore = textIn(objectIn(page, 'response_metadata'), 'next_cursor') !== '';
  const remaining = hasMore && last !== undefined ? textIn(last, 'ts') : null;
  return repliesIn(slack, c, a, of, starts, known, next, remaining, watch);
}

async function repliesIn(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  of: Conversation,
  starts: readonly RawMessage[],
  known: ReplyPlace,
  next: string,
  before: string | null,
  watch: WatchRead,
): Promise<{ replies: Read[]; place: ReplyPlace }> {
  const replies: Read[] = [];
  const ahead = { ...known.ahead };
  let lastRead: string | null = null;
  for (const m of starts) {
    const [ts, latest] = [textIn(m, 'ts'), textIn(m, 'latest_reply')];
    const since = ahead[ts] ?? known.since;
    if (!isTs(latest) || compareTs(latest, since) <= 0) continue;
    let thread;
    try {
      thread = await watch(of.id, (o) => slack.threadSince(c, a, of, ts, since, o));
    } catch (e) {
      // The API enforces the shared per-minute budget, including pages of long threads.
      if (!(e instanceof SlackBusy)) throw e;
      // Another conversation can spend the last call before our first root. Queue that
      // root too, without throwing away the posts already read or moving an existing round.
      if (lastRead === null) {
        if (known.round !== undefined) throw e;
        return { replies, place: { ...known, round: { before: ts, next, inclusive: true } } };
      }
      before = lastRead;
      break;
    }
    lastRead = ts;
    if (thread.upTo !== null) next = oldestOf(next, thread.upTo);
    const fresh = thread.all.filter((x) => x.ts !== ts && compareTs(x.ts, since) > 0);
    replies.push(...fresh);
    ahead[ts] = fresh.map((x) => x.ts).reduce(newestOf, thread.upTo ?? latest);
  }
  const since = before === null ? next : known.since;
  const place: ReplyPlace = { since };
  if (before !== null) place.round = { before, next };
  for (const [ts, until] of Object.entries(ahead)) if (compareTs(until, since) <= 0) delete ahead[ts];
  if (Object.keys(ahead).length > 0) place.ahead = ahead;
  return { replies, place };
}
