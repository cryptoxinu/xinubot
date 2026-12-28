import type { Account, Credentials } from '../../connections/types.ts';
import { listIn, objectIn, textIn } from '../shared/api-reader.ts';
import { LONGEST_MS, type Outcome, type Window, isIn } from './coverage.ts';
import { type SlackConnector, isSaid } from './index.ts';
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

export async function newsOf(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  of: Conversation,
  { window, ...how }: { window: Window } & HowFar,
): Promise<News> {
  const { afterTs, untilTs } = window;
  const wait = how.mostWaitMs === undefined ? {} : { mostWaitMs: how.mostWaitMs };
  const floor = tsAt(how.now - LONGEST_MS);
  const oldest = compareTs(afterTs, floor) < 0 ? afterTs : floor;
  const raw: RawMessage[] = [];
  let [cursor, back] = ['', untilTs ?? tsAt(how.now)];
  let isWhole: boolean;
  let ceiling = untilTs;
  for (let n = 1; ; n += 1) {
    const page = await slack.api.read(
      ...([c, a.id, 'conversations.history'] as const),
      {
        ...{ channel: of.id, oldest, limit: PAGE, inclusive: 'true' },
        ...(ceiling === null ? {} : { latest: ceiling }),
        ...(cursor === '' ? {} : { cursor }),
      },
      wait,
    );
    const got = listIn(page, 'messages').filter((m) => isTs(textIn(m, 'ts')));
    // Later pages can describe newer replies, but cannot show newer top-level posts. Freeze the
    // snapshot before following the cursor. Never advance to the local clock without a message.
    if (n === 1 && untilTs === null && textIn(objectIn(page, 'response_metadata'), 'next_cursor') !== '')
      ceiling = got.map((m) => textIn(m, 'ts')).reduce(newestOf, tsAt(how.now));
    raw.push(...got);
    const next = textIn(objectIn(page, 'response_metadata'), 'next_cursor');
    const last = got.at(-1);
    if (last !== undefined) back = textIn(last, 'ts');
    isWhole = next === '' || next === cursor;
    const isBehind = compareTs(back, afterTs) <= 0;
    if (isWhole || n >= (isBehind ? how.back : how.pages)) break;
    cursor = next;
  }
  const times = raw.flatMap((m) => [textIn(m, 'ts'), textIn(m, 'latest_reply')].filter(isTs));
  const upto =
    untilTs ??
    times.filter((ts) => ceiling === null || compareTs(ts, ceiling) <= 0).reduce(newestOf, afterTs);
  const threadsFrom = isWhole || compareTs(back, floor) <= 0 ? null : back;
  // The last one that was read is told again with the rest that lies before it, so it counts there alone.
  const from = isWhole || compareTs(back, afterTs) <= 0 ? afterTs : back;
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

/** The replies after `since` in the threads that began before `before`, by one page of their starts. */
export async function olderReplies(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  of: Conversation,
  { before, since, now }: { before: string; since: string; now: number },
): Promise<{
  replies: Read[];
  /** Threads that began before this are still to be looked at. Null: none is left. */
  next: string | null;
  /** Of one of these threads the replies were read up to here. Null: of each all. */
  upTo: string | null;
}> {
  const page = await slack.api.read(c, a.id, 'conversations.history', {
    ...{ channel: of.id, latest: before, oldest: tsAt(now - LONGEST_MS), limit: PAGE },
  });
  const starts = listIn(page, 'messages').filter((m) => isTs(textIn(m, 'ts')));
  const replies: Read[] = [];
  let upTo: string | null = null;
  for (const m of starts) {
    const [ts, latest] = [textIn(m, 'ts'), textIn(m, 'latest_reply')];
    if (!isTs(latest) || compareTs(latest, since) <= 0) continue;
    const thread = await slack.threadSince(c, a, of, ts, since);
    if (thread.upTo !== null) upTo = upTo === null ? thread.upTo : oldestOf(upTo, thread.upTo);
    replies.push(...thread.all.filter((x) => x.ts !== ts && compareTs(x.ts, since) > 0));
  }
  const last = starts.at(-1);
  const hasMore = textIn(objectIn(page, 'response_metadata'), 'next_cursor') !== '';
  return { replies, next: hasMore && last !== undefined ? textIn(last, 'ts') : null, upTo };
}
