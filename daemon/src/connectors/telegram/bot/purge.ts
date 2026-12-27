import { isOwnText } from '../../../memory/purge/texts.ts';
import type { PlaceItem, PurgePlace } from '../../../ports.ts';
import type { Store } from '../../../store/index.ts';
import { CHAT, chatsBehind, dropDeleted, forgetChats, textsOf } from './store.ts';

const MESSAGE = 'tgm:';

/**
 * "Forget this chat" (rule 19), and what was deleted at the service. The words of a single message have their place in memory
 * already, which leaves the bare row. A chat that is forgotten goes with its rows, and so with its name.
 */
export function telegramPlace(store: () => Store): PurgePlace {
  const itemsOf = (refs: string[]): { item: PlaceItem; text: string }[] =>
    store().readTx((r) =>
      chatsBehind(r, refs).flatMap((c) => [
        // Its name is no text by which anything else is found: it is that of a person.
        {
          item: { ref: c.ref, kind: 'chat', at: c.lastAt, preview: '', title: titleOf(c.title) },
          text: '',
        },
        ...textsOf(r, c.seqs).map(({ seq, at, text }) => ({
          item: { ref: `${MESSAGE}${seq}`, kind: 'message', at, preview: text },
          text,
        })),
      ]),
    );
  return {
    name: 'telegram_messages/chats',
    ids: [CHAT],
    find: () => Promise.resolve([]),
    derived: (refs) => Promise.try(() => ({ items: itemsOf(refs).map((x) => x.item), digests: [] })),
    read: (refs) =>
      Promise.try(() => itemsOf(refs).map((x) => ({ ...x, isShort: !isOwnText(x.text) }))),
    remove: (refs) => Promise.try(() => store().tx((t) => forgetChats(t, refs))),
    dropDeleted: (e) => Promise.try(() => store().tx((t) => dropDeleted(t, e))),
  };
}
const titleOf = (name: string): string =>
  name === '' ? 'A Telegram chat' : `The Telegram chat with ${name}`;
