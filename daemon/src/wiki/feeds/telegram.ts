import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { MaskSecrets } from '../../connectors/shared/mask.ts';
import type { TelegramMessage } from '../../connectors/telegram/backend.ts';
import type { TelegramConnector } from '../../connectors/telegram/connector.ts';
import { type Said, byOne, dayBounds, dayIn, itemsOf, textOf } from './day.ts';
import type { FeedItem, Somebody, WikiFeed } from './types.ts';

const MOST_CHATS = 200;
const PAGE = 100;
/** A chat that has gone on for longer since the day is read only so far back. */
const MOST_PAGES = 10;

/** Telegram, as far as its messages are kept here: the service gives a bot nothing older (rule 43). */
export function telegramFeed(telegram: () => TelegramConnector, mask: MaskSecrets): WikiFeed {
  const somebody = (m: TelegramMessage): Somebody | null =>
    m.sender === 'owner'
      ? null
      : { handle: m.sender, name: m.senderName === '' ? null : mask(m.senderName).text };
  async function saidIn(
    a: Account,
    { conversation, from, to }: { conversation: string; from: number; to: number },
  ): Promise<{ said: Said[]; isCut: boolean }> {
    const said: Said[] = [];
    let before: string | null = null;
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const { items } = await telegram().of(a).history(a, conversation, before, PAGE);
      for (const m of items)
        if (m.at >= from && m.at < to) said.push({ at: m.at, by: somebody(m), text: mask(m.text).text });
      const oldest = items.at(-1);
      if (oldest === undefined || oldest.at < from || items.length < PAGE) return { said, isCut: false };
      before = oldest.id;
    }
    return { said, isCut: true };
  }
  return {
    ...{ kind: 'telegram', wholeDays: true },
    accounts: (space) => telegram().accounts(space),
    async scan(a, day, _, { zone, hasPage }) {
      const { from, to } = dayBounds(day, zone);
      const chats = await telegram().of(a).chats(a, '', MOST_CHATS);
      const items: FeedItem[] = [];
      let isCut = chats.length >= MOST_CHATS;
      for (const chat of chats) {
        if (chat.lastAt < from || chat.kind === 'channel') continue;
        const place = { conversation: chat.id, from, to };
        const found = await saidIn(a, place);
        isCut ||= found.isCut;
        const other: Somebody | null =
          chat.kind === 'private'
            ? { handle: { kind: 'text_chat', value: chat.id, accountId: a.id }, name: null }
            : null;
        // Where the owner said nothing, only a chat with somebody who has a page is read.
        const isWanted = found.said.some((s) => s.by === null) || (other !== null && hasPage(other.handle));
        if (isWanted) items.push(...itemsOf(a, place, found.said, other));
      }
      return { items, isCut };
    },
    async read(a, s) {
      const day = dayIn(s.ref?.item);
      if (day === null) return 'gone';
      try {
        const text = textOf(byOne((await saidIn(a, day)).said, day.by));
        return text === '' ? 'gone' : { text };
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return 'gone';
        throw e;
      }
    },
  };
}
