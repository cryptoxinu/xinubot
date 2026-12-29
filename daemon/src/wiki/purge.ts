import type { RowPlace } from '../memory/purge/rows.ts';
import type { PurgePlace } from '../ports.ts';
import type { IdPrefix } from '../ids.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { raise } from './rows.ts';
import type { Reader } from './types.ts';

const REFS = '(SELECT value FROM json_each(?1))';
/** The origins of a source are messages of our own chats. */
const FROM = `EXISTS (SELECT 1 FROM json_each(s.ref, '$.from') f WHERE f.value IN ${REFS})`;
const NAMED = `(s.id IN ${REFS} OR ${FROM})`;
const PREFIX = 'wiki:';
const originsOf = (blockedBy: unknown): string[] =>
  typeof blockedBy === 'string' ? (JSON.parse(blockedBy) as string[]) : [];
const KIND = 'page';

/**
 * What a purge takes out of the wiki. It goes by source (rule 22): a model saw the whole page at every writing, so every
 * line of every page that a source was worked into goes with it, and the pages are written again from the others. A line
 * that the owner wrote goes with its page or by its own name, and with no source (R-675).
 */
export const wikiRows: RowPlace[] = [
  {
    ...{ name: 'wiki_sources.ref wiki_sources.title wiki_sources.blob wiki_sources.text' },
    ...{ table: 'wiki_sources', kind: KIND, ids: 'wks_', key: 'x.id', at: 'x.at', blobs: ['blob'] },
    says: "nullif(trim(ifnull(x.title, '') || ' ' || ifnull(x.text, '')), '')",
    title: "'Source of a page'",
    goes: `SELECT s.id AS ref FROM wiki_sources s WHERE ${FROM}
      UNION SELECT k.source_id FROM wiki_links k WHERE k.page_id IN ${REFS} AND NOT EXISTS (
        SELECT 1 FROM wiki_links o WHERE o.source_id = k.source_id AND o.page_id NOT IN ${REFS})`,
    remove(t, keys) {
      for (const key of keys) emptySource(t, key);
    },
  },
  {
    ...{ name: 'wiki_lines.text', table: 'wiki_lines', kind: KIND, ids: 'wkl_', key: 'x.id' },
    ...{
      at: 'x.created_at',
      says: 'x.text',
      title: `'Line of "' || (SELECT p.title FROM wiki_pages p
      WHERE p.id = x.page_id) || '"' || iif(x.by_owner = 1, ', corrected by you', '')`,
    },
    goes: `SELECT l.id AS ref FROM wiki_lines l WHERE l.page_id IN ${REFS}
      OR (l.by_owner = 0 AND l.page_id IN (SELECT k.page_id FROM wiki_links k WHERE k.source_id IN ${REFS} AND k.done_rev IS NOT NULL))`,
    remove(t, keys) {
      for (const key of keys) {
        const page = t.prepare('SELECT page_id AS id FROM wiki_lines WHERE id = ?').get([key])?.['id'];
        t.prepare('DELETE FROM wiki_lines WHERE id = ?').run([key]);
        if (typeof page === 'string') raise(t, page);
      }
    },
  },
  {
    ...{ name: 'wiki_pages.title wiki_pages.aliases', table: 'wiki_pages', kind: KIND, ids: 'wkp_' },
    // Its title is a name, which stands in many places that have nothing to do with the page: `says` would take those.
    ...{ key: 'x.id', at: 'x.created_at', shows: 'x.title', title: "'Page'" },
    remove(t, keys, tombstoneId) {
      for (const key of keys) {
        t.prepare('DELETE FROM wiki_lines WHERE page_id = ?').run([key]);
        t.prepare('DELETE FROM wiki_links WHERE page_id = ?').run([key]);
        // The anchor or the digest of the title stays, so that it does not begin again by itself.
        t.prepare(
          `UPDATE wiki_pages SET title = '', aliases = '[]', state = 'closed', closed_by = ?,
             rev = rev + 1 WHERE id = ?`,
        ).run([tombstoneId, key]);
      }
    },
  },
];

/** The row keeps what says "never again", and nothing of what it was. */
function emptySource(t: Tx, id: string): void {
  const pages = t.prepare('SELECT page_id AS id, done_rev FROM wiki_links WHERE source_id = ?').all([id]);
  t.prepare('DELETE FROM wiki_links WHERE source_id = ?').run([id]);
  t.prepare(
    `UPDATE wiki_sources SET kind = 'mail', account_id = NULL, binding = NULL, ref = NULL, title = NULL, blob = NULL,
       text = NULL, at = created_at, by_owner = 0, by = NULL, text_digest = NULL, state = 'blocked',
       labels = '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}' WHERE id = ?`,
  ).run([id]);
  for (const x of pages) {
    const page = String(x['id']);
    if (x['done_rev'] === null) continue;
    t.prepare('DELETE FROM wiki_lines WHERE page_id = ? AND by_owner = 0').run([page]);
    writeAgain(t, page, { isNew: true });
    raise(t, page);
  }
}
/**
 * The other sources of a page wait once more. One that is forgotten keeps its state, since the undo brings its lines back.
 * `isNew`: no line of it is left but the owner's own.
 */
function writeAgain(t: Tx, page: string, { isNew = false } = {}): void {
  t.prepare(
    `UPDATE wiki_links SET state = 'waiting', read_to = 0, failures = 0
       ${isNew ? ', done_rev = NULL, blocked_rev = NULL' : ''} WHERE page_id = ? AND state <> 'waiting'
       ${isNew ? '' : "AND source_id NOT IN (SELECT id FROM wiki_sources WHERE state = 'blocked')"}`,
  ).run([page]);
}

/** Forgotten: the source is shut, and every page that it was worked into hides what was written since (R-675). */
function shut(t: Tx, given: string, refs: readonly string[]): void {
  // A page of the web that is still being asked for: nothing of it is here yet, and its row says so.
  t.prepare(
    `DELETE FROM wiki_links WHERE source_id IN (SELECT s.id FROM wiki_sources s WHERE s.state = 'fetching' AND ${NAMED})`,
  ).run([given]);
  t.prepare(`DELETE FROM wiki_sources AS s WHERE s.state = 'fetching' AND ${NAMED}`).run([given]);
  const rows = t
    .prepare(`SELECT s.id, s.ref, s.state, s.blocked_by FROM wiki_sources s WHERE ${NAMED}`)
    .all([given]);
  for (const x of rows) {
    const id = String(x['id']);
    const from = [id, ...((JSON.parse(String(x['ref'] ?? '{}')) as { from?: string[] }).from ?? [])];
    const by = [...new Set([...originsOf(x['blocked_by']), ...refs.filter((ref) => from.includes(ref))])];
    t.prepare("UPDATE wiki_sources SET state = 'blocked', blocked_by = ? WHERE id = ?").run([
      ...[JSON.stringify(by), id],
    ]);
    if (x['state'] === 'blocked') continue;
    for (const page of pagesWith(t, id)) {
      t.prepare(
        `UPDATE wiki_links SET blocked_rev = (SELECT rev FROM wiki_pages WHERE id = page_id)
         WHERE page_id = ? AND source_id = ?`,
      ).run([page, id]);
      // From the others alone it is written anew, so that a forgotten mail does not leave a page empty.
      writeAgain(t, page);
      raise(t, page);
    }
  }
}
const pagesWith = (r: Reader, source: string): string[] =>
  r
    .prepare('SELECT page_id AS id FROM wiki_links WHERE source_id = ? AND done_rev IS NOT NULL')
    .all([source])
    .map((x) => String(x['id']));

/** The undo. What was written in between from what the page had before already says it twice, and goes. */
function open(t: Tx, given: string, refs: readonly string[]): void {
  const rows = t
    .prepare(
      `SELECT s.id, s.blocked_by FROM wiki_sources s WHERE s.state = 'blocked' AND s.blocked_by IS NOT NULL AND ${NAMED}`,
    )
    .all([given]);
  for (const x of rows) {
    const id = String(x['id']);
    const left = originsOf(x['blocked_by']).filter((by) => !refs.includes(by));
    t.prepare('UPDATE wiki_sources SET blocked_by = ?, state = ? WHERE id = ?').run([
      ...[left.length === 0 ? null : JSON.stringify(left), left.length === 0 ? 'present' : 'blocked', id],
    ]);
    if (left.length > 0) continue;
    for (const page of pagesWith(t, id)) {
      t.prepare(
        `DELETE FROM wiki_lines WHERE page_id = ?1 AND by_owner = 0 AND hidden_by IS NULL
           AND written_rev > (SELECT blocked_rev FROM wiki_links WHERE page_id = ?1 AND source_id = ?2)
           AND NOT EXISTS (SELECT 1 FROM wiki_links o WHERE o.page_id = ?1 AND o.source_id <> ?2
             AND o.blocked_rev IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM json_each(sources) s JOIN wiki_links k ON k.page_id = ?1
             AND k.source_id = s.value WHERE k.done_rev > (SELECT blocked_rev FROM wiki_links
               WHERE page_id = ?1 AND source_id = ?2))`,
      ).run([page, id]);
      t.prepare('UPDATE wiki_links SET blocked_rev = NULL WHERE page_id = ? AND source_id = ?').run([
        page,
        id,
      ]);
      raise(t, page);
    }
    t.prepare(
      `UPDATE wiki_links SET state = 'done' WHERE done_rev IS NOT NULL AND read_to = 0 AND page_id IN (
         SELECT page_id FROM wiki_links WHERE source_id = ? AND done_rev IS NOT NULL)`,
    ).run([id]);
  }
}

/** The part of the wiki in a purge and in a forget. It is plain SQL, so it works also while the wiki is switched off. */
export function wikiPlace(o: {
  store: () => Store;
  newId: (p: Extract<IdPrefix, 'wks'>) => string;
  now: () => number;
  blobs: () => Pick<BlobStore, 'dropNow'>;
}): PurgePlace {
  const digestsFor = (r: Reader, sql: string, given: string): string[] =>
    r
      .prepare(`SELECT s.space, s.item_digest FROM wiki_sources s WHERE ${sql} ORDER BY s.id`)
      .all([given])
      .map((x) => `${PREFIX}${String(x['space'])}:${String(x['item_digest'])}`);
  const block = (t: Tx, id: string, tombstoneId: string): void => {
    const row = t.prepare('SELECT blocked_by FROM wiki_sources WHERE id = ?').get([id]);
    const by = [...new Set([...originsOf(row?.['blocked_by']), tombstoneId])];
    t.prepare("UPDATE wiki_sources SET state = 'blocked', blocked_by = ? WHERE id = ?").run([
      ...[JSON.stringify(by), id],
    ]);
  };
  return {
    ...{ name: 'wiki', ids: ['wkp_', 'wks_', 'wkl_'] },
    // Its words are looked for by the place that knows its rows.
    find: () => Promise.resolve([]),
    bars(t, refs, tombstoneId, digests) {
      for (const x of t
        .prepare(`SELECT s.id FROM wiki_sources s WHERE s.id IN ${REFS}`)
        .all([JSON.stringify(refs)]))
        block(t, String(x['id']), tombstoneId);
      const ours = (digests ?? []).filter((d) => /^wiki:(?:work|personal):[0-9a-f]{64}$/.test(d));
      for (const d of ours) {
        const [, space = '', digest = ''] = d.split(':');
        const there = t
          .prepare('SELECT id FROM wiki_sources WHERE space = ? AND item_digest = ?')
          .get([space, digest]);
        const id = there === undefined ? o.newId('wks') : String(there['id']);
        if (there === undefined)
          t.prepare(
            `INSERT INTO wiki_sources (id, space, kind, item_digest, at, by_owner, labels, state, created_at)
             VALUES (?1, ?2, 'mail', ?3, ?4, 0, '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}',
               'blocked', ?4)`,
          ).run([id, space, digest, o.now()]);
        block(t, id, tombstoneId);
      }
      return ours;
    },
    barred: (r, tombstoneId) =>
      digestsFor(r, 'EXISTS (SELECT 1 FROM json_each(s.blocked_by) b WHERE b.value = ?1)', tombstoneId),
    remove(_, tombstoneId) {
      // Of an older copy: the same item can stand there under another id, which only its digest finds.
      o.store().tx((t) => {
        for (const x of t
          .prepare(
            `SELECT s.id, s.blob FROM wiki_sources s WHERE (s.ref IS NOT NULL OR s.blob IS NOT NULL OR s.text IS NOT NULL)
               AND EXISTS (SELECT 1 FROM json_each(s.blocked_by) b WHERE b.value = ?1)`,
          )
          .all([tombstoneId])) {
          if (typeof x['blob'] === 'string') o.blobs().dropNow(t, x['blob']);
          emptySource(t, String(x['id']));
        }
      });
      return Promise.resolve();
    },
    hide(t, refs, tombstoneId, undone) {
      const given = JSON.stringify(refs);
      const lines = t
        .prepare(`SELECT id, page_id FROM wiki_lines WHERE id IN ${REFS} AND (hidden_by IS NULL) = ?2`)
        .all([given, undone ? 0 : 1]);
      for (const x of lines) {
        t.prepare('UPDATE wiki_lines SET hidden_by = ? WHERE id = ?').run([
          ...[undone ? null : tombstoneId, String(x['id'])],
        ]);
        raise(t, String(x['page_id']));
      }
      if (undone) {
        t.prepare(
          `UPDATE wiki_pages SET state = 'live', closed_by = NULL, rev = rev + 1
           WHERE id IN ${REFS} AND state = 'closed' AND closed_by IS NOT NULL AND closed_by NOT GLOB 'ent_*'
             AND title <> ''`,
        ).run([given]);
        open(t, given, refs);
      } else {
        t.prepare(
          `UPDATE wiki_pages SET state = 'closed', closed_by = ?2, rev = rev + 1 WHERE id IN ${REFS} AND state = 'live'`,
        ).run([given, tombstoneId]);
        shut(t, given, refs);
      }
    },
  };
}
