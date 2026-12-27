import type { DigestInput } from '../shared/message-source.ts';
import { cutText } from '../mail/message.ts';
import type { News } from './reading.ts';
import {
  type Conversation,
  type DigestThread,
  type Rank,
  type Read,
  type SlackMessage,
  compareTs,
} from './types.ts';
import { refOfMessage, shownOf } from './index.ts';

// How unread messages become the threads of a digest: grouped, ranked and cut to what a model can read, by code alone.

/** About 12,000 tokens, at three characters each, as no language has fewer on average. */
export const MOST_CHARS = 36_000;
const MOST_SEEN = 500;
const MOST_ONE = 4000;
/** A message of rank 1 or 2 is shortened to this before the newest alone are given. */
const LEAST_ONE = 160;
const FIRST_LINE = 140;
/** What stands around the text of one message in the answer of the tool. */
const AROUND = 220;

export interface Ranked extends DigestThread {
  /** The owner has written after the newest of them. */
  isAnswered: boolean;
  /** What a reply answers. */
  threadTs: string;
  newest: Read;
}
export interface Cut {
  /** What the model reads. */
  given: Ranked[];
  /** Ranks 1 and 2 for which there was no room: code writes them on the card itself. */
  written: Ranked[];
  /** So many messages of each conversation are left out. */
  omittedBy: Record<string, number>;
  omitted: number;
}

const isDirect = (of: Conversation): boolean => of.kind === 'dm' || of.kind === 'group_dm';
const isQuestion = (m: Read): boolean => /[?？؟](?:\s|$|["')\]*_~])/u.test(`${m.text} `);

export function threadsOf(of: Conversation, account: string, all: readonly News[]): Ranked[] {
  const messages = new Map(all.flatMap((n) => n.messages).map((m) => [m.ts, m]));
  const whole = new Map(all.flatMap((n) => [...n.threads]));
  const groups = Map.groupBy(messages.values(), (m) =>
    // What somebody writes to the owner alone in a row is one talk, whether or not they use threads.
    m.threadTs === null && isDirect(of) && !whole.has(m.ts) ? 'talk' : (m.threadTs ?? m.ts),
  );
  return [...groups].flatMap(([key, own]) => {
    const unread = own.filter((m) => !m.isOwn).sort((x, y) => compareTs(x.ts, y.ts));
    const newest = unread.at(-1);
    if (newest === undefined) return [];
    const thread = whole.get(key) ?? own;
    const [first] = thread;
    const isUnread = first !== undefined && unread.some((m) => m.ts === first.ts);
    const seen =
      key === 'talk' || first === undefined || isUnread
        ? []
        : [{ ...shownOf(first), text: cutText(first.text, MOST_SEEN) }];
    return [
      {
        ref: refOfMessage(account, of.id, newest.ts),
        rank: rankOf(of, thread, unread),
        ...{ channelId: of.id, channelName: of.name, permalink: newest.permalink, seen },
        unread: unread.map(shownOf),
        isAnswered: thread.some((m) => m.isOwn && compareTs(m.ts, newest.ts) > 0),
        threadTs: key === 'talk' ? newest.ts : key,
        newest,
      },
    ];
  });
}
function rankOf(of: Conversation, thread: readonly Read[], unread: readonly Read[]): Rank {
  if (isDirect(of) || unread.some((m) => m.mentionsOwner)) return 1;
  if (thread.some((m) => m.isOwn)) return 2;
  return unread.some((m) => m.callsMany || isQuestion(m)) ? 3 : 4;
}
export const inOrder = (all: readonly Ranked[]): Ranked[] =>
  all.toSorted((x, y) => x.rank - y.rank || compareTs(y.newest.ts, x.newest.ts));

const costOf = (t: DigestThread, most: number): number =>
  AROUND +
  [...t.seen, ...t.unread].reduce(
    (n, m) => n + AROUND + Math.min(m.text.length, most) + m.authorName.length,
    0,
  );
const shortened = (t: Ranked, most: number): Ranked => {
  const cut = (m: SlackMessage): SlackMessage => ({ ...m, text: cutText(m.text, most) });
  return { ...t, seen: t.seen.map(cut), unread: t.unread.map(cut) };
};

/** Ranks 1 and 2 are shortened before any of them is left to code, and the lower ranks go from the end. */
export function capped(all: readonly Ranked[], most = MOST_CHARS): Cut {
  const sorted = inOrder(all);
  const [must, rest] = [sorted.filter((t) => t.rank <= 2), sorted.filter((t) => t.rank > 2)];
  const total = (list: readonly Ranked[], each: number): number =>
    list.reduce((n, t) => n + costOf(t, each), 0);
  let each = MOST_ONE;
  while (each > LEAST_ONE && total(must, each) > most) each = Math.max(LEAST_ONE, each >> 1);
  const [given, written]: [Ranked[], Ranked[]] = [[], []];
  let left = most;
  const newestFirst = must.toSorted((x, y) => compareTs(y.newest.ts, x.newest.ts));
  const fits = new Set<Ranked>();
  for (const t of newestFirst) {
    const cost = costOf(t, each);
    if (cost > left) continue;
    left -= cost;
    fits.add(t);
  }
  for (const t of must) (fits.has(t) ? given : written).push(fits.has(t) ? shortened(t, each) : t);
  const omittedBy: Record<string, number> = {};
  let isFull = false;
  for (const t of rest) {
    const cost = costOf(t, MOST_ONE);
    isFull ||= cost > left;
    if (isFull) {
      omittedBy[t.channelId] = (omittedBy[t.channelId] ?? 0) + t.unread.length;
      continue;
    }
    left -= cost;
    given.push(shortened(t, MOST_ONE));
  }
  return { given, written, omittedBy, omitted: Object.values(omittedBy).reduce((n, x) => n + x, 0) };
}

/** What code writes of a thread when no model has said anything of it: where, who, and the first line. */
export const firstLine = (t: Ranked): string => {
  const line = t.newest.text.split('\n').find((l) => l.trim() !== '') ?? 'a message without words';
  return cutText(`${placeOf(t)}: ${line.trim()}`.replaceAll(/\s+/g, ' '), FIRST_LINE);
};
export const placeOf = (t: Pick<DigestThread, 'channelId' | 'channelName'>): string =>
  t.channelId.startsWith('D') ? t.channelName : `#${t.channelName}`;
export function itemsOf(account: string, { given, written }: Cut): DigestInput['items'] {
  return [...given, ...written].map((t) => ({
    ref: t.ref,
    thread: {
      ...{ channel: 'slack', account, conversation: t.channelId },
      ...{ threadTs: t.threadTs, ts: t.newest.ts },
    },
    ...{ sender: t.newest.authorName, link: t.permalink, mustShow: t.rank <= 2, answered: t.isAnswered },
    fallback: firstLine(t),
    notRead: filesOf(t),
  }));
}
function filesOf(t: Ranked): string[] {
  const files = t.unread.reduce((n, m) => n + m.files.length, 0);
  return files === 0 ? [] : [`${files} ${files === 1 ? 'file' : 'files'}, not read`];
}
