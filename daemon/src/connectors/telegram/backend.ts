import type { JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Account } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Handle } from '../shared/handles.ts';

// The one seam (rule 1): the tool, the trigger source and the sender know Telegram by this and by nothing else.

export type ChatKind = 'private' | 'group' | 'large_group' | 'channel';
export interface TelegramChat {
  id: string;
  title: string;
  kind: ChatKind;
  lastAt: number;
}
export interface ChatFacts {
  chat: string;
  title: string;
  kind: ChatKind;
  isPublic: boolean;
  count: number;
  members?: Handle[];
}
export type MessageRef = { channel: 'text'; account: string; chat: string; messageId: string };
export interface TelegramMessage {
  ref: MessageRef;
  id: string;
  chat: string;
  chatTitle: string;
  kind: ChatKind;
  sender: Handle | 'owner';
  /** The name of the sender, which they chose themself. Empty for the owner. */
  senderName: string;
  at: number;
  text: string;
  edited: boolean;
  replyTo?: string;
  hasAttachment: boolean;
  attachment?: { kind: 'photo' | 'document' | 'other'; name?: string; bytes?: number };
}
export interface TelegramHistory {
  items: TelegramMessage[];
  /** Whether this is all that was ever said there. */
  complete: boolean;
  /** Since when anything is known of this chat. */
  since: number | null;
  /** Messages of this chat are set aside until it writes again. */
  withheld: boolean;
}

export interface TelegramBackend {
  readonly kind: 'bot' | 'account';
  chats(a: Account, query?: string, limit?: number): Promise<TelegramChat[]>;
  /** The newest first. `before`: the id of a message there. */
  history(a: Account, chat: string, before: string | null, limit: number): Promise<TelegramHistory>;
  search(
    a: Account,
    query: string,
    /** `chat`: in this one, which has to be in reach. `among`: only in those of these that are. */
    o: { chat?: string; among?: readonly string[]; since?: number; limit: number },
  ): Promise<TelegramMessage[]>;
  /** The oldest first, and where to go on. `more`: there is more than was given. */
  newSince(
    a: Account,
    cursor: string | null,
  ): Promise<{ items: TelegramMessage[]; cursor: string; more: boolean }>;
  /** For `newSince`: after everything that is known in this transaction. */
  newest(r: Reader, a: Account): string;
  /**
   * What a message says in this transaction. Null: it was deleted or purged, or may not be read now. `gone_words`: only its
   * words went, because the owner has nothing kept for longer.
   */
  now(r: Reader, a: Account, chat: string, id: string): TelegramMessage | 'gone_words' | null;
  /** Throws `not_found` for a chat that is out of reach. */
  describe(a: Account, chat: string): Promise<ChatFacts>;
  /** Of the connection that is in force: an approval given under another one fits no target of this one. */
  connection(a: Account): string;
  /** Whether the bot or the session may write there at all, and whether it may now. */
  canSend(a: Account, chat: string): Promise<'ok' | 'no_right' | 'out_of_scope' | 'reply_window'>;
  /**
   * Hands over one text, once. It throws `EffectNotApplied` only on proof that nothing has left. `mayGo` is called when the
   * line stands, right before the first byte, and stops everything by throwing.
   */
  send(
    a: Account,
    m: { chat: string; text: string; connection: string },
    o: { signal: AbortSignal; mayGo: () => void },
  ): Promise<{ messageId: string }>;
  file(
    a: Account,
    chat: string,
    messageId: string,
    signal: AbortSignal,
  ): Promise<{ data: Uint8Array; name: string; mediaType: string }>;
}

/** Changes with anything that the owner saw of the chat, and with the connection behind it (rules 8 and 22). */
export const chatDigest = (f: ChatFacts, connection: string): string =>
  sha256Hex(canonicalJson({ chat: f as unknown as JsonObject, connection }));
