import type { SendTarget } from '@xinu/proto';
import type { Account, Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { SampleSource, TargetBuilder, ThreadSource, Waiting } from '../../voices/ports.ts';
import type { Account as VoiceAccount, Excerpt, Recipient, ThreadRef } from '../../voices/types.ts';
import { unanswered } from '../../voices/unanswered.ts';
import { objectIn, listIn, pageIn, textIn } from '../shared/api-reader.ts';
import { confirmedAudience, sourceRef } from '../shared/handles.ts';
import { KEPT_MS, Readings, RecentLook } from '../shared/recent-look.ts';
import { cutText } from '../mail/message.ts';
import { type RecordParts, noteAudience } from './audience-record.ts';
import { SlackBusy, cursorIn } from './api.ts';
import { fitting } from './fitting.ts';
import { type SlackConnector, configOf, isSaid, reasonIn, slackRow } from './index.ts';
import { readersOf } from './members.ts';
import {
  type Conversation,
  type Read,
  type SlackRef,
  atOf,
  compareTs,
  isConversation,
  isTs,
  isUser,
  tsAt,
} from './types.ts';

// What the writer of drafts asks of a channel, answered for Slack (rules 16 to 19 and 27).

export interface VoiceParts extends RecordParts {
  slack: SlackConnector;
}
/** Fewer than any language has on average, so that the text never takes more than it was given. */
const CHARS_A_TOKEN = 3;
/** Of a direct message that is in no thread: so many of the newest are the talk that it belongs to. */
const TALK = 10;
const HISTORY_PAGE = 100;
const REPLY_PAGE = 500;
const MOST_OWN = 2;
const MOST_CHARS = 4000;
/** Of one request of the owner. */
const MOST_SAMPLES = 500;
const SEARCH_PAGE = 100;

const refOf = (thread: ThreadRef): SlackRef => {
  const { channel, account, conversation = '', threadTs = '', ts = threadTs } = thread;
  if (channel !== 'slack' || !isConversation(conversation) || !isTs(threadTs) || !isTs(ts))
    throw new XinuError('invalid_argument', 'a thread of Slack is named by its whole ref', {
      field: 'thread',
    });
  return { channel, account, conversation, threadTs, ts };
};
const rowOf = (p: Pick<VoiceParts, 'store'>, id: string): Account => p.store().readTx((r) => slackRow(r, id));

const SLACK_REQUESTS = 32;
/** The conversation opened for a draft serves its other questions as well. */
const OPENED_MS = 10_000;
/**
 * The threads as they were read last. One draft asks for the same one several times, and Slack counts every question of a
 * minute: what is left of it the owner's own Send needs.
 */
class Threads {
  readonly #p: VoiceParts;
  readonly #opened = new Map<string, { at: number; of: Conversation }>();
  readonly #kept = new Map<string, { at: number; all: Read[] }>();
  constructor(p: VoiceParts) {
    this.#p = p;
  }
  async open(c: Credentials, a: Account, id: string): Promise<Conversation> {
    const now = this.#p.clock.now();
    const of = await this.#p.slack.open(c, a, id);
    for (const [key, { at }] of this.#opened) if (now - at >= OPENED_MS) this.#opened.delete(key);
    this.#opened.set(`${a.id}/${a.binding}/${id}`, { at: now, of });
    return of;
  }
  /** One that was opened for this very draft. Whether the owner has closed it to bots is asked each time. */
  async opened(c: Credentials, a: Account, id: string): Promise<Conversation> {
    this.#p.slack.mustBeOn(a, id);
    const kept = this.#opened.get(`${a.id}/${a.binding}/${id}`);
    const isYoung = kept !== undefined && this.#p.clock.now() - kept.at < OPENED_MS;
    return isYoung ? kept.of : this.open(c, a, id);
  }
  async read(
    c: Credentials,
    a: Account,
    of: Conversation,
    ts: string,
    onNewest?: (all: Read[]) => void,
  ): Promise<{ all: Read[]; leftOut: number | null; complete: Read[] }> {
    const now = this.#p.clock.now();
    for (const [key, { at }] of this.#kept) if (now - at >= KEPT_MS) this.#kept.delete(key);
    const key = this.#key(a, of, ts);
    const kept = this.#kept.get(key);
    const got = await this.#p.slack.threadOf(c, a, of, ts, kept?.all);
    // Keep the newest replies even if time runs out while reading the gap in the excerpt.
    const all = new Map(got.all.map((m) => [m.ts, m]));
    const first = got.all[0];
    // Reuse only a complete middle, with the same root, count and newest reply. Keep its original expiry.
    if (
      got.leftOut !== 0 &&
      kept !== undefined &&
      first?.ts === ts &&
      kept.all[0]?.ts === ts &&
      first.replyCount === kept.all.length - 1 &&
      first.latestReply === kept.all.at(-1)?.ts &&
      got.all.at(-1)?.ts === first.latestReply
    ) {
      for (const m of kept.all) if (!all.has(m.ts)) all.set(m.ts, m);
      const complete = inOrder(all);
      this.#kept.set(key, { at: kept.at, all: complete });
      return { ...got, complete };
    }
    if (got.leftOut !== 0) {
      onNewest?.(got.all);
      const look = c instanceof RecentLook ? c : new RecentLook(c, this.#p.clock, SLACK_REQUESTS);
      const fill = async (): Promise<void> => {
        for await (const page of pages(this.#p.slack, look, a, of, ts))
          for (const m of page) all.set(m.ts, m);
      };
      if (look === c) await fill();
      else {
        look.hasNewest = true;
        await look.read(fill);
      }
    }
    const complete = inOrder(all);
    this.#kept.set(key, { at: now, all: complete });
    return { ...got, complete };
  }
  /** `latest`: the newest reply that has to be in it. Null: any reading of a moment ago will do. */
  async recent(
    c: Credentials,
    a: Account,
    of: Conversation,
    ts: string,
    latest: string | null,
    onNewest?: (all: Read[]) => void,
  ): Promise<Read[]> {
    const kept = this.#kept.get(this.#key(a, of, ts));
    const isYoung = kept !== undefined && this.#p.clock.now() - kept.at < KEPT_MS;
    const hasAll = latest === null || (kept?.all.some((m) => compareTs(m.ts, latest) >= 0) ?? false);
    return isYoung && hasAll ? kept.all : (await this.read(c, a, of, ts, onNewest)).complete;
  }
  #key(a: Account, of: Conversation, ts: string): string {
    return `${a.id}/${a.binding}/${of.id}/${ts}`;
  }
}

interface Talk {
  of: Conversation;
  complete?: Read[];
  all: Read[];
  /** So many were not read before the one at this place. Null: nobody knows how many. */
  holes: Map<number, number | null>;
  /** These are never left out: how it began, and what is answered. */
  must: string[];
}
/** The thread that is meant, or, of a direct message without one, the talk around it. */
async function talkOf(
  { slack }: VoiceParts,
  threads: Threads,
  c: Credentials,
  a: Account,
  ref: SlackRef,
): Promise<Talk> {
  const of = await threads.open(c, a, ref.conversation);
  const { all: thread, leftOut, complete } = await threads.read(c, a, of, ref.threadTs);
  const named = thread.some((m) => m.ts === ref.ts) ? null : (complete.find((m) => m.ts === ref.ts) ?? null);
  // The message that is named must be of this thread, and of no other one.
  if (named === null ? !thread.some((m) => m.ts === ref.ts) : named.threadTs !== ref.threadTs)
    throw new XinuError('not_found', 'there is no such message in this thread');
  if (thread.length > 1 || of.kind !== 'dm') {
    // Of a first message that was deleted nothing is left to show, and the thread goes on without it.
    const begins = thread[0]?.ts === ref.threadTs ? 1 : 0;
    const all = named === null ? thread : [...thread.slice(0, begins), named, ...thread.slice(begins)];
    const holes: [number, number | null][] =
      named === null
        ? [[begins, leftOut]]
        : [
            [begins, null],
            [begins + 1, null],
          ];
    return { of, all, complete, holes: new Map(holes), must: [ref.threadTs, ref.ts] };
  }
  const page = await slack.historyPage(c, a, { channel: of.id, limit: TALK });
  const newest = await slack.read(c, a, of, listIn(page, 'messages'));
  const isThere = newest.some((m) => m.ts === ref.ts);
  return isThere
    ? { of, all: newest, holes: new Map(), must: [ref.ts] }
    : { of, all: [...thread, ...newest], holes: new Map([[1, null]]), must: [ref.ts] };
}
export const slackThreads = (
  p: VoiceParts,
  threads = new Threads(p),
  kept = new Readings<Read[]>(),
): ThreadSource => ({
  async excerpt(thread, maxTokens, _by, forAnswer): Promise<Excerpt> {
    const ref = refOf(thread);
    const a = rowOf(p, ref.account);
    const talk = await p.slack.at(a, (c) => talkOf(p, threads, c, a, ref));
    const { all } = talk;
    const newest = all.at(-1);
    if (newest === undefined)
      throw new XinuError('not_found', 'there is no such thread in this conversation');
    const last = all.findLast((m) => !m.isOwn);
    const audience = forAnswer
      ? await p.slack.at(a, (c) => readersOf(p.slack, c, a, ref.conversation))
      : null;
    return {
      text: textOf(talk, maxTokens * CHARS_A_TOKEN),
      origin: 'untrusted',
      labels: {
        ...{ spaces: [a.space], private: true, untrusted: true },
        privateSources: [sourceRef(a.id, ref.conversation)],
      },
      conversation: ref.conversation,
      ...(audience === null
        ? {}
        : {
            audienceDigest: noteAudience(
              p,
              a,
              audience,
              undefined,
              typeof forAnswer === 'object' ? forAnswer : undefined,
            ),
          }),
      newest: { id: newest.ts, own: newest.isOwn, at: newest.at, text: newest.text },
      people: [ref.conversation],
      newestIncomingId: last?.ts ?? null,
      unanswered: unanswered(talk.complete ?? all, (m) => m.isOwn).map((m) => ({ id: m.ts, text: m.text })),
      ...(last === undefined
        ? {}
        : {
            answer: {
              ref: { ...ref, threadTs: last.threadTs ?? last.ts, ts: last.ts },
              people: [{ handle: ref.conversation, kind: 'to' as const }],
            },
          }),
    };
  },
  /** What the owner wrote last in this thread, and else in this conversation. */
  async ownLast(account: VoiceAccount, to: string[], thread?: ThreadRef): Promise<string[]> {
    const a = rowOf(p, account.id);
    const ref = thread === undefined ? null : refOf(thread);
    const id = ref?.conversation ?? to.find(isConversation);
    if (id === undefined) return [];
    try {
      return await p.slack.at(a, async (c) => {
        const of = await threads.opened(c, a, id);
        const own = (all: readonly Read[]): Read[] =>
          all.filter((m) => m.isOwn && m.text !== '').toReversed();
        const found = ref === null ? [] : own(await threads.recent(c, a, of, ref.threadTs, null));
        if (found.length < MOST_OWN) {
          const page = await p.slack.historyPage(c, a, {
            ...{ channel: id, limit: HISTORY_PAGE },
          });
          const before = own(await p.slack.read(c, a, of, listIn(page, 'messages')));
          found.push(...before.filter((m) => !found.some((x) => x.ts === m.ts)));
        }
        return found.slice(0, MOST_OWN).map((m) => cutText(withoutIds(m.text), MOST_CHARS));
      });
    } catch (e) {
      // They only make a draft sound more like the owner. A service that is busy must not keep it from being written.
      const isBusy = e instanceof SlackBusy || (e instanceof XinuError && e.code === 'timeout');
      if (isBusy || reasonIn(e) === 'server_unreachable') return [];
      throw e;
    }
  },
  async waiting(account: VoiceAccount, to: string[], thread?: ThreadRef): Promise<Waiting[]> {
    const a = rowOf(p, account.id);
    const ref = thread === undefined ? null : refOf(thread);
    // Between two people all of it is one talk. In a room a thread is one of its own, and `excerpt` has read that.
    if (ref !== null && !ref.conversation.startsWith('D')) return [];
    return p.slack.at(a, async (c) => {
      const ids = ref !== null ? [ref.conversation] : [...new Set(to.map(idIn))];
      const look = new RecentLook(c, p.clock, SLACK_REQUESTS);
      const done = new Map<string, () => Read[]>();
      await look.read(async () => {
        for (const one of ids) {
          look.hasNewest = false;
          const id = isConversation(one) ? one : await conversationFor(p.slack, look, a, one, null);
          const of = await threads.opened(look, a, id);
          const key = JSON.stringify([a.id, a.binding, a.generation, id]);
          const now = p.clock.now();
          const said = new Map<string, Read>();
          const replies = new Map<string, Read[]>();
          let stamp: string | undefined;
          for await (const page of pages(p.slack, look, a, of)) {
            if (stamp === undefined && page.length > 0) {
              stamp = JSON.stringify(page.map((m) => [m.ts, m.latestReply, m.replyCount, m.text]));
              const hit = kept.get(key, stamp, now);
              if (hit !== undefined) {
                done.set(id, () => hit);
                break;
              }
              const tag = stamp;
              done.set(id, () => {
                const result = waitingIn(of, inOrder(said), [...replies.values()]);
                kept.put(key, tag, now, result);
                return result;
              });
            }
            for (const m of page) said.set(m.ts, m);
            const begun = page.filter((m) =>
              m.latestReply === null ? m.replyCount > 0 : atOf(m.latestReply) >= look.since,
            );
            begun.sort((x, y) => compareTs(y.latestReply ?? y.ts, x.latestReply ?? x.ts));
            for (const { ts, latestReply } of begun) {
              if (!replies.has(ts)) {
                const collect = (all: Read[]): void => {
                  replies.set(ts, all);
                  look.hasNewest = true;
                };
                collect(await threads.recent(look, a, of, ts, latestReply, collect));
              }
            }
            if (page.length > 0) look.hasNewest = true;
          }
        }
      });
      const found: Waiting[] = [];
      for (const [id, read] of done) {
        for (const { text, ts, threadTs } of read())
          found.push({
            text,
            thread: { channel: 'slack', account: a.id, conversation: id, threadTs: threadTs ?? ts, ts },
          });
      }
      return found;
    });
  },
});
const inOrder = (all: Map<string, Read>): Read[] => [...all.values()].sort((x, y) => compareTs(x.ts, y.ts));
/** Read through short and empty pages. A broken cursor leaves it unknown whether the owner has answered. */
async function* pages(
  slack: SlackConnector,
  c: RecentLook,
  a: Account,
  of: Conversation,
  ts?: string,
): AsyncGenerator<Read[]> {
  const seen = new Set<string>();
  let cursor = '';
  for (;;) {
    const q = {
      channel: of.id,
      limit: ts === undefined ? HISTORY_PAGE : REPLY_PAGE,
      ...(cursor === '' ? {} : { cursor }),
    };
    const page =
      ts === undefined
        ? await slack.historyPage(c, a, { ...q, oldest: tsAt(c.since), inclusive: 'true' })
        : await slack.api.read(c, a.id, 'conversations.replies', { ...q, ts });
    const { items, isWhole } = pageIn(page, 'messages');
    const next = cursorIn(page);
    if (
      !isWhole ||
      items.some((m) => !isTs(textIn(m, 'ts'))) ||
      next === null ||
      seen.has(next) ||
      (next === '' && page['has_more'] === true)
    )
      throw new XinuError('provider_error', 'Slack returned only part of the conversation.');
    yield await slack.read(c, a, of, items.filter(isSaid));
    if (next === '') return;
    seen.add(next);
    cursor = next;
  }
}

/** What nobody has answered for the owner, in the conversation and in each of its threads. */
function waitingIn(of: Conversation, said: Read[], threads: Read[][]): Read[] {
  const isOwn = (m: Read): boolean => m.isOwn;
  if (of.kind === 'dm') {
    const all = new Map([...said, ...threads.flat()].map((m) => [m.ts, m]));
    return unanswered(
      [...all.values()].sort((x, y) => compareTs(x.ts, y.ts)),
      isOwn,
    );
  }
  // An answer in its thread is one to the message that began it.
  const answered = new Set(
    threads.filter((all) => all.some(isOwn)).map(([first]) => first?.threadTs ?? first?.ts),
  );
  return [
    ...unanswered(said, isOwn).filter((m) => !answered.has(m.ts)),
    ...threads.flatMap((all) => unanswered(all, isOwn).filter((m) => m.threadTs !== null)),
  ].sort((x, y) => compareTs(x.ts, y.ts));
}
const headLine = (m: Read): string => {
  const day = new Date(m.at).toISOString().slice(0, 'YYYY-MM-DD HH:MM'.length).replace('T', ' ');
  return `[${day}, ${m.isOwn ? 'the owner' : m.authorName}]`;
};
/** How it began, what is answered and the newest, in the order in which they came, with a mark wherever some are left out. */
function textOf({ all, holes, must }: Talk, most: number): string {
  const kept = fitting(
    all.map((m) => `${headLine(m)}\n${m.text}`),
    most,
    must.map((ts) => all.findIndex((m) => m.ts === ts)),
    '\n\n'.length,
  );
  const out: string[] = [];
  let before = -1;
  for (const [n, text] of kept) {
    const unread = [...holes].flatMap(([at, many]) => (at > before && at <= n ? [many] : []));
    const many = unread.reduce<number>((sum, x) => sum + (x ?? 0), n - before - 1);
    if (unread.includes(null)) out.push('[messages are left out here]');
    else if (many > 0) out.push(`[${many} ${many === 1 ? 'message is' : 'messages are'} left out here]`);
    out.push(text);
    before = n;
  }
  return out.join('\n\n');
}
/** Nobody writes the id of a person beside their name, so a voice does not learn it. */
const withoutIds = (text: string): string =>
  text.replaceAll(/([@#][^\n()@#]{1,80}) \([A-Z][A-Z0-9]{2,30}\)/g, '$1');

/** `team <C0TEAM>` */
const idIn = (handle: string): string => /<([^<>\s]+)>\s*$/.exec(handle)?.[1] ?? handle.trim();

/** Makes the target of a post: one conversation, with who reads it now (rule 20). Nothing here can post it. */
export const slackTargets = (p: VoiceParts): TargetBuilder => ({
  channel: 'slack',
  fits: (handle: string): boolean => {
    const id = idIn(handle);
    return isConversation(id) || isUser(id) || /^#[^\s#]{1,80}$/u.test(id);
  },
  async build(
    account: VoiceAccount,
    to: Recipient[],
    _subject?: string,
    thread?: ThreadRef,
    attachments = [],
  ): Promise<SendTarget> {
    if (attachments.length > 0)
      throw new XinuError(
        'unsupported',
        'a file cannot be posted in Slack yet; say in the message where it is',
      );
    const a = rowOf(p, account.id);
    const ref = thread === undefined ? null : refOf(thread);
    if (ref !== null && ref.account !== a.id)
      throw new XinuError('invalid_argument', 'a reply goes out from the account that got the message');
    const [one, ...more] = [...new Set(to.map((r) => idIn(r.handle)))];
    if (one === undefined || more.length > 0)
      throw new XinuError('invalid_argument', 'a post goes to one conversation; draft one for each', {
        field: 'recipients',
      });
    return p.slack.at(a, async (c) => {
      const conversation = await conversationFor(p.slack, c, a, one, ref);
      const now = await readersOf(p.slack, c, a, conversation);
      const root = ref === null ? null : await p.slack.message(c, a, now.of, ref.threadTs);
      if (ref !== null) {
        // A thread outlives its first message: a reply that still stands in it shows that it is there.
        if (root === null ? ref.ts === ref.threadTs : root.threadTs !== null)
          throw new XinuError('not_found', 'there is no such thread in this conversation');
        if (
          ref.ts !== ref.threadTs &&
          (await p.slack.message(c, a, now.of, ref.ts))?.threadTs !== ref.threadTs
        )
          throw new XinuError('not_found', 'there is no such message in this thread');
      }
      return {
        ...{ channel: 'slack', account: a.id, conversation },
        // Between two people one goes on in the talk itself, and in a thread only where there is one.
        ...(ref === null || (now.of.kind === 'dm' && root?.replyCount === 0)
          ? {}
          : { threadTs: ref.threadTs }),
        ...{ audienceDigest: noteAudience(p, a, now), attachments: [] },
      };
    });
  },
});
/** A reply goes to where the thread is, whoever is named beside it as long as they are in that very place. */
async function conversationFor(
  slack: SlackConnector,
  c: Credentials,
  a: Account,
  handle: string,
  ref: SlackRef | null,
): Promise<string> {
  const { all } = await slack.joined(c, a);
  const name = handle.replace(/^#/, '').toLowerCase();
  const found = isConversation(handle)
    ? [handle]
    : isUser(handle)
      ? all.filter((x) => x.user === handle).map((x) => x.id)
      : all.filter((x) => !x.kind.endsWith('dm') && x.name.toLowerCase() === name).map((x) => x.id);
  if (ref !== null) {
    const isThere = found.includes(ref.conversation) || (isUser(handle) && !ref.conversation.startsWith('D'));
    if (isThere) return ref.conversation;
    throw new XinuError('invalid_argument', 'this thread is in another conversation than the recipient', {
      field: 'recipients',
    });
  }
  const [id, ...more] = found;
  if (id !== undefined && more.length === 0) return id;
  throw new XinuError(
    'not_found',
    isUser(handle)
      ? 'the owner has no direct messages with this person yet; they can begin one in Slack'
      : 'the owner is in no such conversation; name it by its id from the operation channels',
    { field: 'recipients' },
  );
}

/** The owner's own messages of a time, by the audience that they have confirmed. What comes of them are proposals (rule 27). */
export const slackSamples =
  (p: VoiceParts): SampleSource =>
  async (account, o) => {
    const a = rowOf(p, account.id);
    const owner = configOf(a).ownerUserId ?? '';
    const most = Math.min(o.limit, MOST_SAMPLES);
    if (owner === '') return [];
    const found = await p.slack.at(a, async (c) => {
      const { all } = await p.slack.joined(c, a);
      const mine = new Map(all.map((x) => [x.id, x]));
      const out: { of: Conversation; m: Read }[] = [];
      for (let page = 1; out.length < most; page += 1) {
        const said = await p.slack.api.read(c, a.id, 'search.messages', {
          ...{ query: `from:<@${owner}>`, sort: 'timestamp', sort_dir: 'desc', count: SEARCH_PAGE, page },
        });
        const hits = listIn(objectIn(said, 'messages'), 'matches');
        for (const raw of hits) {
          const of = mine.get(textIn(objectIn(raw, 'channel'), 'id'));
          if (of === undefined || !isTs(textIn(raw, 'ts')) || atOf(textIn(raw, 'ts')) < o.since) continue;
          // One that the owner has closed is not read for this either.
          if (p.slack.channel(a, of).access === 'none') continue;
          const [m] = await p.slack.read(c, a, of, [raw]);
          if (m?.isOwn === true && m.text !== '') out.push({ of, m });
        }
        const last = hits.at(-1);
        if (hits.length < SEARCH_PAGE || last === undefined || atOf(textIn(last, 'ts')) < o.since) break;
      }
      return out.slice(0, most);
    });
    const groups = Map.groupBy(found, ({ of }) =>
      p.store().readTx((r) => confirmedAudience(r, a.space, of.user ?? of.id)),
    );
    return [...groups].flatMap(([audience, items]) =>
      // Of whom the owner has said nothing, their messages teach nothing.
      audience === null
        ? []
        : [
            {
              ...{ space: a.space, channel: 'slack', audience },
              items: items.map(({ of, m }) => ({
                ...{ text: withoutIds(m.text), at: m.at, conversation: `${of.id}/${m.threadTs ?? m.ts}` },
                reply: m.threadTs !== null,
              })),
            },
          ],
    );
  };
