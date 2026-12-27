import { othersFirst } from '../../../clock.ts';
import type { Reader } from '../../../engine/rows.ts';
import type { Indexer } from '../../../memory/indexer.ts';
import { OLD_CHAT } from '../../../memory/old-chats.ts';
import type { PlaceItem, PurgePlace } from '../../../ports.ts';
import type { Store, Tx } from '../../../store/index.ts';
import { dropFromIndex, indexAgain } from './index.ts';

const REFS = '(SELECT value FROM json_each(?1))';
/** So many conversations go in one transaction. */
const AT_ONCE = 100;

/** In SQL: the messages that go with their conversation, and the entries of the index in which they stand. */
export const MESSAGES_THAT_GO = `
  SELECT id AS ref FROM imported_chats WHERE '${OLD_CHAT}' || chat IN ${REFS}
  UNION SELECT c.id FROM imported_chats x JOIN chunks c ON c.kind = 'document'
    AND c.path >= '${OLD_CHAT}' || x.chat || '.' AND c.path < '${OLD_CHAT}' || x.chat || '/'
  WHERE (x.id IN ${REFS} OR '${OLD_CHAT}' || x.chat IN ${REFS})
    AND x.position BETWEEN CAST(substr(c.path, instr(c.path, '#p') + 2) AS INTEGER)
      AND CAST(substr(c.path, instr(c.path, '-') + 1) AS INTEGER)`;

const chatsWhere = (r: Reader, where: string, given: string, limit = -1): string[] =>
  r
    .prepare(`SELECT DISTINCT chat FROM imported_chats WHERE ${where} LIMIT ?`)
    .all([given, limit])
    .map((x) => String(x['chat']));
const OF_IMPORTS = `import_id IN ${REFS}`;

/** Forgets the rows and the entries of these conversations, as far as they came with these imports. */
function forget(t: Tx, chats: readonly string[], imports: string): void {
  dropFromIndex(t, chats);
  const gone = t.prepare(`DELETE FROM imported_chats WHERE chat = ?2 AND ${OF_IMPORTS}`);
  for (const chat of chats) gone.run([imports, chat]);
}

/**
 * What goes with an import, also while the module that reads such folders is off. The keys stay: nothing comes back. The
 * list from which its conversations were kept remembers that they are gone, and does not offer them once more.
 */
export function purgeImports(t: Tx, imports: string[]): void {
  const mark = t.prepare(
    `UPDATE imports SET source_blob = NULL, report = '{}', state = iif(state = 'reading', 'failed', state) WHERE id = ?`,
  );
  const isGone = t.prepare(
    `UPDATE imports SET report = json_set(report, '$.chatsGone', json('true')) WHERE report ->> '$.chatsBy' = ?`,
  );
  for (const id of imports) {
    isGone.run([id]);
    mark.run([id]);
  }
  const refs = JSON.stringify(imports);
  forget(t, chatsWhere(t, OF_IMPORTS, refs), refs);
}

/** A message, a conversation, or all that came with one import, as a place of the purge and of a forget. */
export function chatPlace(o: { store: () => Store; indexer: () => Pick<Indexer, 'put'> }): PurgePlace {
  const itemsOf = (refs: readonly string[]): PlaceItem[] =>
    o.store().readTx((r) =>
      r
        .prepare(
          `SELECT 'chats:' || import_id AS ref, count(DISTINCT chat) AS n, min(created_at) AS at FROM imported_chats
           WHERE ${OF_IMPORTS} GROUP BY import_id
           UNION ALL
           SELECT '${OLD_CHAT}' || chat, 1, min(created_at) FROM imported_chats
           WHERE chat IN (SELECT substr(value, ${OLD_CHAT.length + 1}) FROM json_each(?1)
             WHERE substr(value, 1, ${OLD_CHAT.length}) = '${OLD_CHAT}')
           GROUP BY chat`,
        )
        .all([JSON.stringify(refs)])
        .map((x) => ({
          ...{ ref: String(x['ref']), kind: 'message', at: Number(x['at']) },
          ...{ title: 'Your earlier assistant', preview: `Earlier conversations: ${String(x['n'])}` },
        })),
    );
  /** The conversations of which something is named, without those of a whole import. */
  const touched = (r: Reader, refs: string): string[] =>
    chatsWhere(r, `(id IN ${REFS} OR '${OLD_CHAT}' || chat IN ${REFS})`, refs);
  return {
    ...{ name: 'imported_chats', ids: ['och_', OLD_CHAT, 'imp_'] },
    // Its words are looked for by the place that knows its rows.
    find: () => Promise.resolve([]),
    derived: (refs) => Promise.resolve({ items: itemsOf(refs), digests: [] }),
    read: (refs) =>
      Promise.resolve(itemsOf(refs).map((item) => ({ item, text: item.preview, isShort: true }))),
    async remove(given) {
      const refs = JSON.stringify(given);
      const { store, indexer } = o;
      store().tx((t) => {
        const chats = touched(t, refs);
        t.prepare(`DELETE FROM imported_chats WHERE '${OLD_CHAT}' || chat IN ${REFS}`).run([refs]);
        // An empty row holds the place of a message, so that no later import brings it back.
        t.prepare(`UPDATE imported_chats SET text = '' WHERE id IN ${REFS}`).run([refs]);
        for (const chat of chats) indexAgain(t, indexer(), chat);
      });
      for (;;) {
        const isThrough = store().tx((t) => {
          const chats = chatsWhere(t, OF_IMPORTS, refs, AT_ONCE);
          forget(t, chats, refs);
          // One that has grown came with two imports.
          for (const chat of chats) indexAgain(t, indexer(), chat);
          return chats.length < AT_ONCE;
        });
        if (isThrough) return;
        await othersFirst();
      }
    },
    hide(t, given) {
      const refs = JSON.stringify(given);
      for (const chat of new Set([...touched(t, refs), ...chatsWhere(t, OF_IMPORTS, refs)]))
        indexAgain(t, o.indexer(), chat);
    },
  };
}
