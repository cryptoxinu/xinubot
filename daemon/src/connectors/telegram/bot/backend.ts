import type { Account } from '../../../connections/types.ts';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { Reader } from '../../../engine/rows.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import { XinuError } from '../../../errors.ts';
import type { Clock } from '../../../ports.ts';
import type { Store } from '../../../store/index.ts';
import type { AccountWork } from '../../shared/account-work.ts';
import { botOf, mustWork, telegramRow, tokenOf } from '../account.ts';
import type {
  ChatFacts,
  MessageRef,
  TelegramBackend,
  TelegramChat,
  TelegramHistory,
  TelegramMessage,
} from '../backend.ts';
import { type BotClient, BotRefused, MOST_FILE, TokenInUse } from './client.ts';
import { REPLY } from './methods.ts';
import {
  type StoredMessage,
  chatIn,
  chatsIn,
  hasWithheld,
  lastFromThem,
  messageIn,
  messagesIn,
  messagesSince,
  searchIn,
} from './store.ts';

const DAY = 24 * 60 * 60_000;
/** A search without a chat goes through so many, the newest first (rule 3). */
const MOST_CHATS = 10;
const AT_ONCE = 100;
/** Without a receipt by then nobody knows whether it went (rule 11). */
const SEND_MS = 30_000;

export interface BotBackendParts {
  clock: Clock;
  store: () => Store;
  client: BotClient;
  work: Pick<AccountWork, 'at'>;
}

/** One message as everybody else reads it. */
export function shownMessage(m: StoredMessage): TelegramMessage {
  const ref: MessageRef = { channel: 'text', account: m.account, chat: m.chat, messageId: m.id };
  const { attachment } = m;
  return {
    ...{ ref, id: m.id, chat: m.chat, chatTitle: m.chatTitle, kind: 'private', at: m.at, text: m.text },
    sender: m.isOwn ? 'owner' : { kind: 'text_chat', value: m.chat, accountId: m.account },
    ...{ senderName: m.sender, edited: m.edited, hasAttachment: attachment !== null },
    ...(m.replyTo === null ? {} : { replyTo: m.replyTo }),
    ...(attachment === null
      ? {}
      : {
          attachment: {
            kind: attachment.kind,
            ...(attachment.name === undefined ? {} : { name: attachment.name }),
            ...(attachment.bytes === undefined ? {} : { bytes: attachment.bytes }),
          },
        }),
  };
}
const outOfReach = (): never => {
  throw new XinuError('not_found', 'there is no such chat in this account');
};

/** Telegram through a bot that the owner has connected to their account. It reads what is kept here, and nothing else. */
export class BotBackend implements TelegramBackend {
  readonly kind = 'bot';
  readonly #p: BotBackendParts;

  constructor(p: BotBackendParts) {
    this.#p = p;
  }
  #read<T>(a: Account, fn: (r: Reader) => T): Promise<T> {
    return Promise.try(() =>
      this.#p.store().readTx((r) => {
        mustWork(telegramRow(r, a.id));
        return fn(r);
      }),
    );
  }

  chats(a: Account, query = '', limit = 20): Promise<TelegramChat[]> {
    const wanted = query.normalize('NFKC').toLowerCase().trim();
    return this.#read(a, (r) =>
      chatsIn(r, a.id)
        .filter((c) => c.title.normalize('NFKC').toLowerCase().includes(wanted))
        .slice(0, limit)
        .map((c) => ({ ...c, kind: 'private' as const })),
    );
  }
  history(a: Account, chat: string, before: string | null, limit: number): Promise<TelegramHistory> {
    return this.#read(a, (r) => {
      const known = chatIn(r, a.id, chat) ?? outOfReach();
      return {
        items: messagesIn(r, a.id, chat, { before, limit }).map(shownMessage),
        // The service has no history for a bot, so that nobody here can say what was before.
        ...{ complete: false, since: known.since, withheld: hasWithheld(r, a.id) },
      };
    });
  }
  search(
    a: Account,
    query: string,
    o: { chat?: string; since?: number; limit: number },
  ): Promise<TelegramMessage[]> {
    return this.#read(a, (r) => {
      if (o.chat !== undefined && chatIn(r, a.id, o.chat) === null) outOfReach();
      const chats =
        o.chat === undefined
          ? chatsIn(r, a.id)
              .slice(0, MOST_CHATS)
              .map((c) => c.id)
          : [o.chat];
      return searchIn(r, a.id, query, { chats, since: o.since ?? 0, limit: o.limit }).map(shownMessage);
    });
  }
  newSince(
    a: Account,
    cursor: string | null,
  ): Promise<{ items: TelegramMessage[]; cursor: string; more: boolean }> {
    return this.#read(a, (r) => {
      const from = Number(cursor ?? 0);
      const all = messagesSince(r, a.id, from, AT_ONCE);
      const last = all.at(-1)?.seq ?? from;
      return { items: all.map(shownMessage), cursor: String(last), more: all.length === AT_ONCE };
    });
  }
  describe(a: Account, chat: string): Promise<ChatFacts> {
    return Promise.try(() => this.#p.store().readTx((r) => factsIn(r, a, chat)));
  }
  connection(a: Account): string {
    return botOf(a)?.connectionId ?? '';
  }
  canSend(a: Account, chat: string): Promise<'ok' | 'no_right' | 'out_of_scope' | 'reply_window'> {
    return Promise.try(() =>
      this.#p.store().readTx((r) => {
        const bot = botOf(telegramRow(r, a.id));
        if (bot === null || bot.connectionId === '' || !bot.rights.includes(REPLY)) return 'no_right';
        if (chatIn(r, a.id, chat) === null) return 'out_of_scope';
        const last = lastFromThem(r, a.id, chat);
        return last === null || last <= this.#p.clock.now() - DAY ? 'reply_window' : 'ok';
      }),
    );
  }

  async send(
    a: Account,
    m: { chat: string; text: string; connection: string },
    { signal, mayGo }: { signal: AbortSignal; mayGo: () => void },
  ): Promise<{ messageId: string }> {
    const got: { hasBegun: boolean; id?: string } = { hasBegun: false };
    const onLine = (): void => {
      const now = this.#p.store().readTx((r) => botOf(telegramRow(r, a.id)));
      if (now?.connectionId !== m.connection || m.connection === '')
        throw new EffectNotApplied('the bot was connected anew since this was approved');
      mayGo();
      got.hasBegun = true;
    };
    try {
      await this.#p.work.at(
        a,
        async (c) => {
          got.id = await this.#p.client.send(
            tokenOf(c),
            { chat: m.chat, text: m.text, connectionId: m.connection },
            { signal: c.signal ?? signal, onLine, totalMs: SEND_MS },
          );
        },
        { signal },
      );
    } catch (e) {
      // The service has it, and only what came after went wrong here, as with a pause at the last byte.
      if (got.id === undefined) throw got.hasBegun && !isProvenNo(e) ? e : notSent(e);
    }
    if (got.id === undefined) throw new XinuError('provider_error', 'Telegram gave no receipt');
    return { messageId: got.id };
  }

  async file(
    a: Account,
    chat: string,
    messageId: string,
    signal: AbortSignal,
  ): Promise<{ data: Uint8Array; name: string; mediaType: string }> {
    const m = await this.#read(a, (r) => messageIn(r, a.id, chat, messageId) ?? outOfReach());
    const { attachment } = m;
    if (attachment === null) throw new XinuError('not_found', 'this message has no file');
    const { fileId } = attachment;
    if (attachment.kind === 'other' || fileId === undefined)
      throw new XinuError('unsupported', 'only a photo or a document is saved from Telegram');
    if ((attachment.bytes ?? 0) > MOST_FILE) throw new XinuError('too_large', 'it is larger than 20 MB');
    const data = await this.#p.work.at(
      a,
      (c) => this.#p.client.file(tokenOf(c), fileId, c.signal ?? signal),
      { signal },
    );
    const name =
      attachment.name ?? (attachment.kind === 'photo' ? `photo-${messageId}.jpg` : `file-${messageId}`);
    return { data, name, mediaType: attachment.mediaType ?? 'application/octet-stream' };
  }
}

/** For whoever reads them in a transaction of their own. */
export function factsIn(r: Reader, a: Pick<Account, 'id'>, chat: string): ChatFacts {
  const { title } = chatIn(r, a.id, chat) ?? outOfReach();
  return {
    ...{ chat, title, kind: 'private', isPublic: false, count: 2 },
    members: [{ kind: 'text_chat', value: chat, accountId: a.id }],
  };
}
/** Only the service itself says these, after it has read the question. */
const isProvenNo = (e: unknown): boolean =>
  e instanceof BotRefused ||
  e instanceof TokenInUse ||
  (e instanceof ConnectionError && e.reason === 'key_rejected');
const notSent = (e: unknown): EffectNotApplied =>
  e instanceof EffectNotApplied
    ? e
    : Object.assign(
        new EffectNotApplied(isProvenNo(e) ? 'Telegram did not take the message' : 'nothing has left yet'),
        { cause: e },
      );
