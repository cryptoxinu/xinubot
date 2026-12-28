import type { Account } from '../../../connections/types.ts';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { Reader } from '../../../engine/rows.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import { XinuError } from '../../../errors.ts';
import type { Logger } from '../../../log.ts';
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
import { isAway } from './gaps.ts';
import { REPLY } from './methods.ts';
import {
  type StoredMessage,
  chatIn,
  chatsIn,
  hasWithheld,
  lastFromThem,
  messageIn,
  messageOrWhy,
  messagesIn,
  messagesSince,
  newestSeq,
  searchIn,
} from './store.ts';

const DAY = 24 * 60 * 60_000;
const AT_ONCE = 100;
const NO_SIGNAL = new AbortController().signal;
/** Without a receipt by then nobody knows whether it went (rule 11). */
const SEND_MS = 30_000;

export interface BotBackendParts {
  clock: Clock;
  store: () => Store;
  client: BotClient;
  work: Pick<AccountWork, 'at'>;
  log: () => Logger;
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
  /** `isAway`: nothing of what is kept may be read, as nobody knows yet what the owner has taken away since (rule 21). */
  #read<T>(a: Account, fn: (r: Reader, isAway: boolean) => T): Promise<T> {
    return Promise.try(() =>
      this.#p.store().readTx((r) => {
        mustWork(telegramRow(r, a.id));
        return fn(r, this.#isAway(r, a));
      }),
    );
  }
  #isAway(r: Reader, a: Pick<Account, 'id'>): boolean {
    return isAway(r, a.id, this.#p.clock.now());
  }

  chats(a: Account, query = '', limit = 20): Promise<TelegramChat[]> {
    const wanted = query.normalize('NFKC').toLowerCase().trim();
    return this.#read(a, (r, isAway) =>
      (isAway ? [] : chatsIn(r, a.id))
        .filter((c) => c.title.normalize('NFKC').toLowerCase().includes(wanted))
        .slice(0, limit)
        .map((c) => ({ ...c, kind: 'private' as const })),
    );
  }
  history(a: Account, chat: string, before: string | null, limit: number): Promise<TelegramHistory> {
    return this.#read(a, (r, isAway) => {
      const known = (isAway ? null : chatIn(r, a.id, chat)) ?? outOfReach();
      return {
        items: messagesIn(r, a.id, chat, { before, limit }).map(shownMessage),
        // The service has no history for a bot, so that nobody here can say what was before.
        ...{ complete: false, since: known.since, withheld: hasWithheld(r, a.id, chat) },
      };
    });
  }
  search(
    a: Account,
    query: string,
    o: { chat?: string; among?: readonly string[]; since?: number; limit: number },
  ): Promise<TelegramMessage[]> {
    return this.#read(a, (r, isAway) => {
      if (o.chat !== undefined && (isAway || chatIn(r, a.id, o.chat) === null)) outOfReach();
      if (isAway) return [];
      const chats =
        o.chat === undefined
          ? chatsIn(r, a.id)
              .map((c) => c.id)
              .filter((chat) => o.among?.includes(chat) ?? true)
          : [o.chat];
      return searchIn(r, a.id, query, { chats, since: o.since ?? 0, limit: o.limit }).map(shownMessage);
    });
  }
  newSince(
    a: Account,
    cursor: string | null,
  ): Promise<{ items: TelegramMessage[]; cursor: string; more: boolean }> {
    return this.#read(a, (r, isAway) => {
      const from = Number(cursor ?? 0);
      const all = isAway ? [] : messagesSince(r, a.id, from, AT_ONCE);
      const last = all.at(-1)?.seq ?? from;
      return { items: all.map(shownMessage), cursor: String(last), more: all.length === AT_ONCE };
    });
  }
  newest(r: Reader): string {
    return String(newestSeq(r));
  }
  now(r: Reader, a: Account, chat: string, id: string): TelegramMessage | 'gone_words' | null {
    if (this.#isAway(r, a)) return null;
    const m = messageOrWhy(r, a.id, chat, id);
    // Words that are kept for days are gone only when the owner has purged them.
    if (m === 'gone_words') return botOf(a)?.keepDays === 0 ? m : null;
    return m === null ? null : shownMessage(m);
  }
  describe(a: Account, chat: string): Promise<ChatFacts> {
    return Promise.try(() =>
      this.#p.store().readTx((r) => (this.#isAway(r, a) ? outOfReach() : factsIn(r, a, chat))),
    );
  }
  connection(a: Account): string {
    return botOf(a)?.connectionId ?? '';
  }
  /**
   * The last word of the other person is of the last day by the clock of the service, which decides it, and by the one of
   * this Mac. While the service does not say what time it is, nothing goes, and that is the reason given (rule 23).
   */
  async canSend(a: Account, chat: string): Promise<'ok' | 'no_right' | 'out_of_scope' | 'reply_window'> {
    const found = this.#p.store().readTx((r) => {
      const row = telegramRow(r, a.id);
      const bot = botOf(row);
      if (bot === null || bot.connectionId === '' || !bot.rights.includes(REPLY)) return 'no_right';
      if (this.#isAway(r, a) || chatIn(r, a.id, chat) === null) return 'out_of_scope';
      const last = lastFromThem(r, a.id, chat);
      if (last === null || last <= this.#p.clock.now() - DAY) return 'reply_window';
      return { row, last };
    });
    if (typeof found === 'string') return found;
    const { row, last } = found;
    // Nothing leaves an account that rests, and `mayLeave` says why.
    if (row.paused || row.state !== 'ok') return 'ok';
    const now = await this.#serviceTime(row);
    if (now === null)
      throw new XinuError(
        'timeout',
        'Telegram did not say what time it is, so it is not known whether an answer here is still taken; try again in a minute',
      );
    return last <= now - DAY ? 'reply_window' : 'ok';
  }
  async #serviceTime(a: Account): Promise<number | null> {
    try {
      return await this.#p.work.at(a, (c) => this.#p.client.time(tokenOf(c), c.signal ?? NO_SIGNAL));
    } catch (e) {
      this.#p.log().error('telegram.time', e, { account: a.id });
      return null;
    }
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
    const m = await this.#read(
      a,
      (r, isAway) => (isAway ? null : messageIn(r, a.id, chat, messageId)) ?? outOfReach(),
    );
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
