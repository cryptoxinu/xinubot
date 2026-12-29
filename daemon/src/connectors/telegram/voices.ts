import type { Labels, SendTarget } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { TargetBuilder, ThreadSource, Waiting } from '../../voices/ports.ts';
import type {
  Account as VoiceAccount,
  Attachment,
  Excerpt,
  Recipient,
  ThreadRef,
} from '../../voices/types.ts';
import { unanswered } from '../../voices/unanswered.ts';
import { sourceRef } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import type { TelegramMessage } from './backend.ts';
import type { TelegramConnector } from './connector.ts';

// What the writer of drafts asks of a channel, answered for Telegram.

const MOST_READ = 30;
const MOST_OWN = 2;
const CHARS_A_TOKEN = 3;
/** The number of a person, which is also that of the private chat with them. */
const CHAT = /^[1-9]\d{0,15}$/;

export interface VoiceParts {
  telegram: TelegramConnector;
  mask: MaskSecrets;
}
const chatOf = (thread: ThreadRef): string => {
  const { chat } = thread;
  if (thread.channel !== 'text' || chat === undefined)
    throw new XinuError('invalid_argument', 'a chat is named by its whole ref', { field: 'thread' });
  return chat;
};
const lineOf = (m: TelegramMessage): string => {
  const day = new Date(m.at).toISOString().slice(0, 'YYYY-MM-DD HH:MM'.length).replace('T', ' ');
  return `[${day}, ${m.sender === 'owner' ? 'the owner' : m.senderName}]\n${m.text}`;
};

export const telegramThreads = ({ telegram, mask }: VoiceParts): ThreadSource => ({
  async excerpt(thread: ThreadRef, maxTokens: number): Promise<Excerpt> {
    const chat = chatOf(thread);
    const a = telegram.row(thread.account);
    const { items } = await telegram.of(a).history(a, chat, null, MOST_READ);
    const [newest] = items;
    if (newest === undefined) throw new XinuError('not_found', 'there is no such chat in this account');
    const lines: string[] = [];
    let left = maxTokens * CHARS_A_TOKEN;
    for (const m of items) {
      if (left <= 0) break;
      const line = lineOf(m).slice(0, left);
      lines.unshift(line);
      left -= line.length;
    }
    const last = items.find((m) => m.sender !== 'owner');
    return {
      ...{ text: lines.join('\n\n'), origin: 'untrusted', conversation: chat, people: [chat] },
      labels: {
        ...{ spaces: [a.space], private: true, untrusted: true },
        privateSources: [sourceRef(a.id, chat)],
      },
      newest: { id: newest.id, own: newest.sender === 'owner', at: newest.at, text: newest.text },
      newestIncomingId: last?.id ?? null,
      ...(last === undefined
        ? {}
        : {
            answer: {
              ref: { channel: 'text', account: a.id, chat },
              people: [{ handle: chat, kind: 'to' as const }],
            },
          }),
      unanswered: unanswered(items.toReversed(), (m) => m.sender === 'owner').map(({ id, text }) => ({
        id,
        text,
      })),
    };
  },
  async ownLast(account: VoiceAccount, to: string[]): Promise<string[]> {
    const [chat, ...more] = to;
    if (chat === undefined || more.length > 0 || !CHAT.test(chat)) return [];
    const a = telegram.row(account.id);
    try {
      const { items } = await telegram.of(a).history(a, chat, null, MOST_READ);
      return items
        .filter((m) => m.sender === 'owner' && m.text !== '')
        .slice(0, MOST_OWN)
        .map((m) => mask(m.text).text);
    } catch (e) {
      // Nothing is known of a chat that has not written yet.
      if (e instanceof XinuError && e.code === 'not_found') return [];
      throw e;
    }
  },
  async waiting(account: VoiceAccount, to: string[], thread?: ThreadRef): Promise<Waiting[]> {
    // One chat is one talk, and `excerpt` has read it.
    if (thread !== undefined) return [];
    const a = telegram.row(account.id);
    const found: Waiting[] = [];
    for (const chat of new Set(to)) {
      const { items } = await telegram.of(a).history(a, chat, null, MOST_READ);
      const ref: ThreadRef = { channel: 'text', account: account.id, chat };
      const theirs = unanswered(items.toReversed(), (m) => m.sender === 'owner');
      found.push(...theirs.map(({ text }) => ({ text, thread: ref })));
    }
    return found;
  },
  // Anybody can write to the bot under the name of the owner's account, and what stands there came from outside (rule 4).
  ownLabels: (account: VoiceAccount, to: string[]): Labels => ({
    ...{ spaces: [], private: true, untrusted: true },
    privateSources: to.map((chat) => sourceRef(account.id, chat)),
  }),
});

export const telegramTargets = ({ telegram, mask }: VoiceParts): TargetBuilder => ({
  channel: 'text',
  fits: (handle) => CHAT.test(handle),
  async nameOf(account: VoiceAccount, chat: string): Promise<string | null> {
    try {
      const { facts } = await telegram.chat(telegram.row(account.id), chat);
      return mask(facts.title).text;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  },
  async build(
    account: VoiceAccount,
    to: Recipient[],
    _subject?: string,
    _thread?: ThreadRef,
    attachments: Attachment[] = [],
  ): Promise<SendTarget> {
    const [only, ...more] = [...new Set(to.map((r) => r.handle))];
    if (only === undefined || more.length > 0 || !CHAT.test(only))
      throw new XinuError('invalid_argument', 'a Telegram message goes to one private chat', {
        field: 'recipients',
      });
    if (attachments.length > 0)
      throw new XinuError('unsupported', 'a Telegram message from here has no file');
    const { digest } = await telegram.chat(telegram.row(account.id), only);
    return {
      ...{ channel: 'text', account: account.id, chat: only, participants: [only] },
      ...{ membersDigest: digest, attachments: [] },
    };
  },
});
