import type { Account, Credentials } from '../../connections/types.ts';
import { listIn, objectIn, textIn } from '../shared/api-reader.ts';
import { LONGEST_MS, type Outcome, type Window, isIn } from './coverage.ts';
import { type SlackConnector, isSaid } from './index.ts';
import { type Conversation, type RawMessage, type Read, compareTs, isTs, newestOf, tsAt } from './types.ts';

// What is new in one conversation: messages that stand in it, and replies in threads that began in the last 14 days. A
// reply counts by its own time. Slack says of the start of a thread when its newest reply came, and nothing says it of a
// thread that is older, so without a socket those stay unread, and whoever asks is told so.

const PAGE = 200;

export interface News extends Outcome {
  /** Oldest first, those of the owner among them, each once. */
  messages: Read[];
  /** Of each thread with something new, by its first message: all of it. */
  threads: Map<string, Read[]>;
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
  for (let n = 1; ; n += 1) {
    const page = await slack.api.read(
      ...([c, a.id, 'conversations.history'] as const),
      {
        ...{ channel: of.id, oldest, limit: PAGE, inclusive: 'true' },
        // Slack's clock and ours differ, so without an end nothing is said about one.
        ...(untilTs === null ? {} : { latest: untilTs }),
        ...(cursor === '' ? {} : { cursor }),
      },
      wait,
    );
    const got = listIn(page, 'messages').filter((m) => isTs(textIn(m, 'ts')));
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
  const upto = untilTs ?? times.reduce(newestOf, afterTs);
  // The last one that was read is told again with the rest that lies before it, so it counts there alone.
  const from = isWhole || compareTs(back, afterTs) <= 0 ? afterTs : back;
  const range = { afterTs: from, untilTs: upto };
  const isNew = (ts: string): boolean => isIn(ts, range);

  const fresh = await slack.read(
    ...([c, a, of] as const),
    raw.filter((m) => isSaid(m) && isNew(textIn(m, 'ts'))),
    wait,
  );
  const found = new Map(fresh.map((m) => [m.ts, m]));
  const threads = new Map<string, Read[]>();
  for (const m of raw) {
    const [ts, latest] = [textIn(m, 'ts'), textIn(m, 'latest_reply')];
    if (!isTs(latest) || compareTs(latest, from) <= 0) continue;
    const all = await slack.threadOf(c, a, of, ts, wait);
    const news = all.filter((x) => x.ts !== ts && isNew(x.ts));
    if (news.length > 0 || isNew(ts)) threads.set(ts, all);
    for (const x of news) found.set(x.ts, x);
  }
  return {
    ...{ window, threads },
    messages: [...found.values()].sort((x, y) => compareTs(x.ts, y.ts)),
    covered: compareTs(upto, from) > 0 ? range : null,
    gap: compareTs(from, afterTs) > 0 ? { afterTs, untilTs: from, why: 'limit' } : null,
  };
}
