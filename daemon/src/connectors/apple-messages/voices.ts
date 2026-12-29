import type { SendTarget, TextChat, TextMessage } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { SampleSource, TargetBuilder, ThreadSource, Waiting } from '../../voices/ports.ts';
import type { SampleBatch } from '../../voices/samples.ts';
import type {
  Account as VoiceAccount,
  Attachment,
  Excerpt,
  Recipient,
  ThreadRef,
} from '../../voices/types.ts';
import { unanswered } from '../../voices/unanswered.ts';
import { confirmedAudience, sourceRef } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import type { TextConnector } from './connector.ts';
import { isReachable, membersDigest, newChat, normal, people } from './members.ts';
import { namesIn, wordsOf } from './names.ts';

// What the writer of drafts asks of a channel, answered for the texts of this Mac.

const MOST_READ = 30;
const MOST_OWN = 2;
/** For what still waits for an answer: so far back, and so many texts of each talk. */
const LATELY_MS = 30 * 86_400_000;
const MOST_LATELY = 100;
const CHARS_A_TOKEN = 3;
/** The sampler reads the newest chats, and of each its newest texts. */
const SAMPLED_CHATS = 60;
const SAMPLED_TEXTS = 100;

export interface VoiceParts {
  clock: Clock;
  store: () => Store;
  texts: TextConnector;
  mask: MaskSecrets;
}
function chatOf(thread: ThreadRef): string {
  const { chat } = thread;
  if (thread.channel !== 'text' || chat === undefined)
    throw new XinuError('invalid_argument', 'a chat is named by its whole ref', { field: 'thread' });
  return chat;
}
const isOwn = (m: TextMessage): boolean => m.sender === 'owner';

export const textThreads = ({ clock, store, texts, mask }: VoiceParts): ThreadSource => ({
  async excerpt(thread: ThreadRef, maxTokens: number): Promise<Excerpt> {
    const chat = chatOf(thread);
    const a = texts.row(thread.account);
    const all = await texts.history(a, [chat], { limit: MOST_READ });
    const newest = all.at(-1);
    if (newest === undefined) throw new XinuError('not_found', 'there is no such chat in Messages');
    const names = store().readTx((r) => namesIn(r, a.space));
    const lines: string[] = [];
    let left = maxTokens * CHARS_A_TOKEN;
    for (const m of all.toReversed()) {
      if (left <= 0) break;
      const day = new Date(m.at).toISOString().slice(0, 'YYYY-MM-DD HH:MM'.length).replace('T', ' ');
      const who = isOwn(m) ? 'the owner' : (names.get(normal(m.sender)) ?? m.sender);
      const line = `[${day}, ${who}]\n${wordsOf(m, mask)}`.slice(0, left);
      lines.unshift(line);
      left -= line.length;
    }
    return {
      ...{ text: lines.join('\n\n'), origin: 'untrusted', conversation: chat, people: newest.members },
      labels: {
        ...{ spaces: [a.space], private: true, untrusted: true },
        privateSources: [sourceRef(a.id, chat)],
      },
      newest: { id: newest.id, own: isOwn(newest), at: newest.at, text: wordsOf(newest, mask) },
      newestIncomingId: all.findLast((m) => !isOwn(m))?.id ?? null,
      unanswered: unanswered(all, isOwn).map((m) => ({ id: m.id, text: wordsOf(m, mask) })),
    };
  },
  waiting: (account: VoiceAccount, to: string[]): Promise<Waiting[]> =>
    waitingFrom({ texts, mask }, texts.row(account.id), to, clock.now() - LATELY_MS),
  async ownLast(account: VoiceAccount, to: string[], thread?: ThreadRef): Promise<string[]> {
    const a = texts.row(account.id);
    const chat = await ownChatWith(texts, a, to, thread);
    if (chat === undefined) return [];
    const all = await texts.history(a, [chat], { limit: MOST_READ });
    return all
      .filter((m) => isOwn(m) && m.text !== '')
      .slice(-MOST_OWN)
      .toReversed()
      .map((m) => mask(m.text).text);
  },
});

/**
 * What these people wrote lately and the owner has not answered, the newest last: in a chat with one of them, and in every
 * group that they are in. The chats of one person, one for each service, are one talk. `from` is left out where the chat has
 * exactly these people: an answer goes to the chat there, and else to that one alone.
 */
async function waitingFrom(
  { texts, mask }: Pick<VoiceParts, 'texts' | 'mask'>,
  a: Account,
  to: readonly string[],
  since: number,
): Promise<Waiting[]> {
  const wanted = people(to);
  const talks = new Map<string, TextChat[]>();
  for (const c of await texts.chats(a)) {
    const members = people(c.members);
    if (c.own || c.lastAt < since || !members.some((m) => wanted.includes(m))) continue;
    const talk = c.group ? c.chat : members.join();
    talks.set(talk, [...(talks.get(talk) ?? []), c]);
  }
  const found: TextMessage[] = [];
  for (const chats of talks.values()) {
    const all = await texts.history(
      a,
      chats.map((c) => c.chat),
      { limit: MOST_LATELY },
    );
    const isTheirs = (m: TextMessage): boolean => !m.group || wanted.includes(normal(m.sender));
    found.push(...unanswered(all, isOwn).filter((m) => m.at >= since && isTheirs(m)));
  }
  return found
    .toSorted((x, y) => x.at - y.at)
    .map((m) => ({
      text: wordsOf(m, mask),
      thread: { channel: 'text', account: a.id, chat: m.chat },
      ...(people(m.members).join() === wanted.join() ? {} : { from: normal(m.sender) }),
    }));
}

/** Exactly these people, and this chat first. What the owner says in a group is no example for one of them alone. */
async function ownChatWith(
  texts: TextConnector,
  a: Account,
  to: readonly string[],
  thread: ThreadRef | undefined,
): Promise<string | undefined> {
  const wanted = people(to);
  const fits = (c: TextChat): boolean =>
    c.group === wanted.length > 1 && people(c.members).join('\n') === wanted.join('\n');
  const there = thread?.['chat'] === undefined ? null : await texts.chat(a, thread['chat']);
  if (there !== null && fits(there)) return there.chat;
  return (await texts.with(a, wanted)).find(fits)?.chat;
}

const target = (account: string, c: Pick<TextChat, 'chat' | 'members'>, files: Attachment[]): SendTarget => ({
  ...{ channel: 'text', account, chat: c.chat, participants: people(c.members) },
  membersDigest: membersDigest(c.members),
  attachments: files.map((f) => ({ name: f.name, sha256: f.sha256, size: f.size ?? 0 })),
});

/**
 * The one chat that a text to these people goes to. A person has one for each service at the most, and then it is the
 * newest: all of them are the same person. Of groups there has to be exactly one, or nobody knows which is meant.
 */
export async function chatFor(
  texts: TextConnector,
  account: string,
  to: readonly string[],
  thread?: ThreadRef,
): Promise<Pick<TextChat, 'chat' | 'members'>> {
  const wanted = people(to);
  const [only, ...more] = wanted;
  const a = texts.row(account);
  if (thread !== undefined) {
    const there = await texts.chat(a, chatOf(thread));
    if (there !== null && people(there.members).join('\n') === wanted.join('\n')) return there;
  }
  const isGroup = more.length > 0;
  const chats = (await texts.with(a, wanted)).filter((c) => c.group === isGroup);
  const [chat, second] = chats;
  // Who has a chat here can be answered, also at the short number of a service. Anybody else needs an address in full.
  if (only === undefined || (chat === undefined && !wanted.every(isReachable)))
    throw new XinuError(
      'invalid_argument',
      'a text goes to telephone numbers with their country, or to mail addresses',
      { field: 'recipients' },
    );
  if (!isGroup) return chat ?? { chat: newChat(only), members: [only] };
  if (chat === undefined)
    throw new XinuError(
      'unsupported',
      'there is no group with exactly these people in Messages. Write to each of them, or ask the owner to begin the group there',
    );
  if (second !== undefined) {
    const each = chats.map((c) => `${c.chat} (last text ${new Date(c.lastAt).toISOString()})`).join(', ');
    throw new XinuError(
      'ambiguous_target',
      `several groups have exactly these people: ${each}. Ask the owner which one, and give its chat as the thread`,
    );
  }
  return chat;
}

export const textTargets = ({ texts, store }: VoiceParts): TargetBuilder => ({
  channel: 'text',
  fits: isReachable,
  /** Those with whom there is a chat of the two of them. */
  async known(account: VoiceAccount, handles: readonly string[]): Promise<string[]> {
    const a = texts.row(account.id);
    const known: string[] = [];
    for (const h of handles) if ((await texts.with(a, [h])).some((c) => !c.group)) known.push(h);
    return known;
  },
  nameOf: (account: VoiceAccount, handle: string): Promise<string | null> =>
    Promise.resolve(
      store().readTx((r) => namesIn(r, texts.row(account.id).space).get(normal(handle)) ?? null),
    ),
  async build(
    account: VoiceAccount,
    to: Recipient[],
    _subject?: string,
    thread?: ThreadRef,
    attachments: Attachment[] = [],
  ): Promise<SendTarget> {
    const chat = await chatFor(
      texts,
      account.id,
      to.map((r) => r.handle),
      thread,
    );
    return target(account.id, chat, attachments);
  },
});

/** The owner's own texts of the last year, for the people whose audience they have confirmed (rule 22). */
export const textSamples =
  ({ store, texts, mask }: VoiceParts): SampleSource =>
  async (account, { since, limit }): Promise<SampleBatch[]> => {
    const a = texts.row(account.id);
    const batches = new Map<string, SampleBatch>();
    let left = limit;
    for (const c of await texts.chats(a, SAMPLED_CHATS)) {
      const [person] = c.members;
      if (left <= 0 || c.lastAt < since) break;
      if (c.group || c.own || person === undefined) continue;
      const audience = store().readTx((r) => confirmedAudience(r, a.space, person));
      if (audience === null) continue;
      const all = await texts.history(a, [c.chat], { limit: SAMPLED_TEXTS });
      const items = all.flatMap((m, n) => {
        if (!isOwn(m) || m.text === '' || m.at < since) return [];
        const clean = mask(m.text);
        // What had a secret in it is no example of anything.
        if (clean.all > 0) return [];
        const before = all[n - 1];
        return [
          { text: clean.text, at: m.at, conversation: c.chat, reply: before !== undefined && !isOwn(before) },
        ];
      });
      const kept = items.slice(-left);
      left -= kept.length;
      const batch = batches.get(audience) ?? {
        space: a.space,
        channel: 'text' as const,
        audience,
        items: [],
      };
      batch.items.push(...kept);
      batches.set(audience, batch);
    }
    return [...batches.values()].filter((b) => b.items.length > 0);
  };
