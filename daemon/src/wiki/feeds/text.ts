import type { TextChat, TextMessage } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { TextConnector } from '../../connectors/apple-messages/connector.ts';
import type { Under } from '../../connectors/shared/account-work.ts';
import { type Handle, parseHandle } from '../../connectors/shared/handles.ts';
import type { MaskSecrets } from '../../connectors/shared/mask.ts';
import { XinuError } from '../../errors.ts';
import { type Said, byOne, dayBounds, dayIn, itemsOf, textOf } from './day.ts';
import type { FeedItem, Somebody, WikiFeed } from './types.ts';

/** What Xinu Host gives of one question. */
const MOST_CHATS = 200;
const PAGE = 100;
/** A chat that has gone on for longer since the day is read only so far back. */
const MOST_PAGES = 10;

/** A number or an address. The names from which services write are nobody's address. */
const handleOf = (raw: string): Handle | null => parseHandle(raw.includes('@') ? 'email' : 'phone', raw);

/** The owner's texts, which Xinu Host reads and nobody keeps a second time (rule 43). */
export function textFeed(texts: () => TextConnector, mask: MaskSecrets): WikiFeed {
  const somebody = (m: TextMessage): Somebody => ({
    handle: handleOf(m.sender) ?? { kind: 'text_chat', value: m.chat },
    name: null,
  });
  /** Of a group only the owner's own words are taken. */
  async function saidIn(
    a: Account,
    { conversation, from, to }: { conversation: string; from: number; to: number },
    under: Under,
  ): Promise<{ said: Said[]; isCut: boolean }> {
    const said: Said[] = [];
    let before = to;
    for (let n = 0; n < MOST_PAGES; n += 1) {
      const all = await texts().history(a, [conversation], { before, limit: PAGE }, under);
      for (const m of all) {
        const isOwners = m.sender === 'owner';
        if (m.at < from || m.at >= to || (m.group && !isOwners)) continue;
        said.push({ at: m.at, by: isOwners ? null : somebody(m), text: mask(m.text).text });
      }
      const oldest = all[0];
      if (oldest === undefined || oldest.at < from || all.length < PAGE) return { said, isCut: false };
      // More than a page in one and the same moment: what is older cannot be asked for.
      if (oldest.at >= before) return { said, isCut: true };
      before = oldest.at;
    }
    return { said, isCut: true };
  }
  /** The one person in it whom the owner knows by a number or an address. */
  const otherIn = (c: TextChat): Somebody | null => {
    const handle = c.group || c.own ? null : handleOf(c.members[0] ?? '');
    return handle === null ? null : { handle, name: null };
  };
  return {
    ...{ kind: 'text', wholeDays: true },
    accounts: (space) => texts().accounts(space),
    async scan(a, day, under, { zone, hasPage }) {
      const { from, to } = dayBounds(day, zone);
      const chats = await texts().chats(a, MOST_CHATS, under);
      const items: FeedItem[] = [];
      let isCut = chats.length >= MOST_CHATS && chats.every((c) => c.lastAt >= from);
      for (const chat of chats) {
        const other = otherIn(chat);
        if (chat.lastAt < from || (!chat.group && (other === null || !hasPage(other.handle)))) continue;
        const place = { conversation: chat.chat, from, to };
        const found = await saidIn(a, place, under);
        isCut ||= found.isCut;
        items.push(...itemsOf(a, place, found.said, other));
      }
      return { items, isCut };
    },
    async read(a, s, under) {
      const day = dayIn(s.ref?.item);
      if (day === null) return 'gone';
      try {
        const text = textOf(byOne((await saidIn(a, day, under)).said, day.by));
        return text === '' ? 'gone' : { text };
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return 'gone';
        throw e;
      }
    },
  };
}
