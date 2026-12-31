import { othersFirst } from '../../../clock.ts';
import type { Reader } from '../../../engine/rows.ts';
import type { Indexer } from '../../../memory/indexer.ts';
import { OLD_CHAT } from '../../../memory/old-chats.ts';
import type { PlaceItem, PurgePlace } from '../../../ports.ts';
import type { BlobStore, Store, Tx } from '../../../store/index.ts';
import { purgeArchives } from '../archives.ts';
import { forgetAudiences, handOver } from '../brought.ts';
import { dropParts } from '../parts.ts';
import { namesByKey } from './begins.ts';
import { recoverReports } from './earlier-reports.ts';
import { type Gone, digestsOf, goneBy, goneIn, isDigest, isShort, putGone, shortOf } from './gone.ts';
import { dropFromIndex, indexAgain } from './index.ts';
import { forgetNames } from './names.ts';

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

/** Close the tap immediately. With several earlier attempts, the keys decide when the whole list is gone. */
function markLists(t: Tx, imports: string): void {
  t.prepare(
    `UPDATE imports SET report = json_set(report,
       iif(json_array_length(report, '$.earlierKeys') > 0 AND json_array_length(report, '$.chatsWere') > 0,
         '$.chatsClosed', '$.chatsGone'), json('true'))
     WHERE report ->> '$.chatsBy' IN ${REFS} AND ifnull(report ->> '$.chatsGone', 0) = 0`,
  ).run([imports]);
}
/** One that is still read ends at its next write: from the tombstone on it brings nothing more. */
function endReading(t: Tx, imports: readonly string[]): void {
  const refs = JSON.stringify(imports);
  markLists(t, refs);
  const ended = t
    .prepare(
      `UPDATE imports SET state = 'failed', report = '{}' WHERE id IN ${REFS} AND state = 'reading' RETURNING id`,
    )
    .all([refs]);
  for (const { id } of ended) dropParts(t, String(id));
}

/** Of a conversation of which nothing is here any more nobody has to know how it went. */
const forgetMarks = (t: Tx): void =>
  void t
    .prepare(
      `UPDATE import_items SET said_count = NULL, said_digest = NULL, said_begins = NULL WHERE said_digest IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM imported_chats x WHERE x.chat = import_items.key)`,
    )
    .run();

/** What goes with an import, also while the module that reads such folders is off. The keys stay: nothing comes back. */
export function purgeImports(t: Tx, imports: string[]): void {
  const mark = t.prepare(
    `UPDATE imports SET source_blob = NULL, report = '{}', known_by = NULL, came_from = NULL,
       state = iif(state = 'reading', 'failed', state)
     WHERE id = ?`,
  );
  const refs = JSON.stringify(imports);
  markLists(t, refs);
  for (const id of imports) {
    mark.run([id]);
    dropParts(t, id);
  }
  forget(t, chatsWhere(t, OF_IMPORTS, refs), refs);
  forgetMarks(t);
  handOver(t, imports);
}

/**
 * What these refs take away of each conversation, by its source. An import takes the messages that it has brought, and the
 * whole of a conversation of which no other one has brought any: then nothing of it comes back, however it goes on.
 */
function goneWith(r: Reader, refs: readonly string[]): Gone[] {
  const ids = JSON.stringify(refs);
  const all = new Map<string, Gone>(
    refs.flatMap((ref) => (ref.startsWith(OLD_CHAT) ? [wholeOf(shortOf(ref.slice(OLD_CHAT.length)))] : [])),
  );
  const parts: Gone[] = [];
  const brought = r
    .prepare(
      `SELECT x.chat, min(x.position) AS first, max(x.position) AS last, EXISTS (SELECT 1 FROM imported_chats o
         WHERE o.chat = x.chat AND o.import_id NOT IN ${REFS}) AS others
       FROM imported_chats x WHERE ${OF_IMPORTS} GROUP BY x.chat`,
    )
    .all([ids]);
  for (const x of brought) {
    const chat = shortOf(String(x['chat']));
    if (x['others'] === 1) parts.push({ chat, from: Number(x['first']), to: Number(x['last']) });
    else all.set(...wholeOf(chat));
  }
  const runs: { chat: string; from: number; to: number }[] = [];
  for (const x of r
    .prepare(`SELECT chat, position FROM imported_chats WHERE id IN ${REFS} ORDER BY chat, position`)
    .all([ids])) {
    const [chat, position] = [shortOf(String(x['chat'])), Number(x['position'])];
    const last = runs.at(-1);
    if (last?.chat === chat && last.to + 1 === position) last.to = position;
    else runs.push({ chat, from: position, to: position });
  }
  const some = [...parts, ...runs].filter(({ chat }) => !all.has(chat));
  return [...all.values(), ...some].filter(({ chat }) => isShort(chat));
}
const wholeOf = (chat: string): [string, Gone] => [chat, { chat, from: 0, to: null }];

/** The same is gone under all of these names, so it does not come back from a folder that is called something else. */
function whereverItStands(r: Reader, all: readonly Gone[]): Gone[] {
  const lengths: Gone[] = [];
  const names = namesByKey(
    r,
    all.map((g) => g.chat),
    lengths,
  );
  const aliases = all.flatMap((g) => (names.get(g.chat) ?? []).map((chat) => ({ ...g, chat })));
  return [...all, ...[...lengths, ...aliases].map((g) => ({ ...g, alias: true }))];
}

/**
 * In an older copy of the database the same message can stand under another id, or have come with another import. So what
 * the purge has written down by its source goes too. Says whether there may be more of it.
 */
function removeBarred(t: Tx, indexer: Pick<Indexer, 'put'>, tombstoneId: string): boolean {
  const still = t
    .prepare(
      `SELECT DISTINCT x.chat FROM imported_chats_gone g JOIN imported_chats x ON x.chat >= g.chat AND x.chat < g.chat || 'g'
         AND x.position BETWEEN g.from_position AND ifnull(g.to_position, x.position)
       WHERE g.tombstone_id = ? AND x.text <> '' LIMIT ?`,
    )
    .all([tombstoneId, AT_ONCE])
    .map((x) => String(x['chat']));
  const blank = t.prepare(
    `UPDATE imported_chats SET text = '' WHERE chat = ?1 AND EXISTS (SELECT 1 FROM imported_chats_gone g
       WHERE g.tombstone_id = ?2 AND g.chat = ?3
         AND position BETWEEN g.from_position AND ifnull(g.to_position, position))`,
  );
  const drop = t.prepare(
    `DELETE FROM imported_chats WHERE chat = ?1 AND EXISTS (SELECT 1 FROM imported_chats_gone g
       WHERE g.tombstone_id = ?2 AND g.chat = ?3 AND g.from_position = 0 AND g.to_position IS NULL)`,
  );
  for (const chat of still) {
    for (const go of [drop, blank]) go.run([chat, tombstoneId, shortOf(chat)]);
    indexAgain(t, indexer, chat);
  }
  return still.length === AT_ONCE;
}

/** A message, a conversation, or all that came with one import, as a place of the purge and of a forget. */
export function chatPlace(o: {
  store: () => Store;
  blobs: () => Pick<BlobStore, 'addRef' | 'dropNow' | 'putIn' | 'readNow'>;
  now: () => number;
  indexer: () => Pick<Indexer, 'put'>;
}): PurgePlace {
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
    bars(t, refs, tombstoneId, digests) {
      // Before the import is ended, as what it has brought by now stands in its rows. A line that is done again says it by
      // itself: an older database may not know that another import had brought the rest.
      if (refs.some((ref) => ref.startsWith('imp_') || ref.startsWith(OLD_CHAT) || ref.startsWith('och_')))
        recoverReports(t, o.blobs());
      const gone = digests === null ? whereverItStands(t, goneWith(t, refs)) : goneIn(digests);
      if (gone.length > 0) putGone(t, tombstoneId, gone, o.now());
      const imports = refs.filter((ref) => ref.startsWith('imp_'));
      if (imports.length > 0) endReading(t, imports);
      return (digests ?? []).filter(isDigest);
    },
    barred: (r, tombstoneId) => digestsOf(goneBy(r, tombstoneId)),
    async remove(given, tombstoneId) {
      const refs = JSON.stringify(given);
      const { store, blobs, indexer } = o;
      store().tx((t) => {
        // Before the rows go that say what came out of which.
        purgeArchives(t, blobs(), given, tombstoneId);
        forgetAudiences(t, given);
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
        if (isThrough) break;
        await othersFirst();
      }
      while (store().tx((t) => removeBarred(t, indexer(), tombstoneId))) await othersFirst();
      store().tx((t) => {
        forgetNames(t, blobs());
        forgetMarks(t);
      });
    },
    hide(t, given) {
      const refs = JSON.stringify(given);
      for (const chat of new Set([...touched(t, refs), ...chatsWhere(t, OF_IMPORTS, refs)]))
        indexAgain(t, o.indexer(), chat);
    },
  };
}
