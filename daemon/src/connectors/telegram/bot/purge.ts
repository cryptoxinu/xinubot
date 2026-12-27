import type { Reader } from '../../../engine/rows.ts';
import { entriesIn } from '../../../memory/people-handles.ts';
import { accountsIn } from '../../../memory/purge/accounts.ts';
import { isOwnText } from '../../../memory/purge/texts.ts';
import type { PlaceItem, PurgePlace } from '../../../ports.ts';
import type { Store } from '../../../store/index.ts';
import { TELEGRAM } from '../account.ts';
import { CHAT, chatRef, chatsBehind, dropDeleted, dropOf, forgetChats, textsOf } from './store.ts';

const MESSAGE = 'tgm:';

/**
 * "Forget this chat" (rule 19), and what was deleted at the service. The words of a single message have their place in memory
 * already, which leaves the bare row. A chat that is forgotten goes with its rows, and so with its name. With a person goes
 * the chat with them.
 */
export function telegramPlace(store: () => Store): PurgePlace {
  const itemsOf = (refs: string[]): { item: PlaceItem; text: string }[] =>
    store().readTx((r) =>
      chatsBehind(r, [...refs, ...chatsOf(r, refs)]).flatMap((c) => [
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
    read: (refs) => Promise.try(() => itemsOf(refs).map((x) => ({ ...x, isShort: !isOwnText(x.text) }))),
    remove: (refs) =>
      Promise.try(() =>
        store().tx((t) => {
          forgetChats(t, refs);
          // Of a connection whose every message goes no bare row stays either: its place at the service goes too, and by a
          // row without one it would look as if the bot had been away since.
          const seqs = refs.flatMap((ref) =>
            ref.startsWith(MESSAGE) ? [Number(ref.slice(MESSAGE.length))] : [],
          );
          for (const account of accountsIn(refs)) dropOf(t, account, seqs);
        }),
      ),
    dropDeleted: (e) => Promise.try(() => store().tx((t) => dropDeleted(t, e))),
  };
}
/** The chats with these people, in the space where the owner knows them. */
function chatsOf(r: Reader, refs: readonly string[]): string[] {
  const people = refs.filter((ref) => ref.startsWith('ent_'));
  if (people.length === 0) return [];
  return r
    .prepare(
      `SELECT e.handles, a.id FROM entities e JOIN accounts a ON a.space = e.space AND a.kind = ?
       WHERE e.id IN (SELECT value FROM json_each(?))`,
    )
    .all([TELEGRAM, JSON.stringify(people)])
    .flatMap((x) =>
      entriesIn(x['handles']).flatMap((h) =>
        h.kind === 'text_chat' ? [chatRef(r, String(x['id']), h.value)] : [],
      ),
    );
}
const titleOf = (name: string): string =>
  name === '' ? 'A Telegram chat' : `The Telegram chat with ${name}`;
