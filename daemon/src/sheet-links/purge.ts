import type { RowPlace } from '../memory/purge/rows.ts';
import type { Row, Tx } from '../store/index.ts';

const REFS = '(SELECT value FROM json_each(?1))';
const LINK = "'shl:' || l.space || '/' || l.collection";
/**
 * The links that end with these things: with their tracker, with a row that a line became, with what such a row held, and
 * with their file. The next step would bring back what was deleted, so the whole link goes and not one line of it.
 */
const ENDS = `
  SELECT l.space, l.collection FROM sheet_links l
  WHERE ${LINK} IN ${REFS} OR 'col:' || l.space || '/' || l.collection IN ${REFS}
    OR EXISTS (SELECT 1 FROM sheet_base b WHERE b.space = l.space AND b.collection = l.collection
      AND (b.record_id IN ${REFS} OR 'shb:' || b.rowid IN ${REFS} OR b.record_id IN (
        SELECT h.record_id FROM record_history h WHERE 'rch:' || h.id IN ${REFS})))
    OR EXISTS (SELECT 1 FROM doc_files d WHERE d.id IN ${REFS} AND d.space = l.space
      AND d.place = 'folder:' || l.folder_id || '/' || l.rel_path)`;

/** Whether a card tells of a link, open or settled: each names the file, so it goes with the link and with the tracker. */
export const TELLS_OF_LINK = `(kind = 'notice'
  AND body ->> 'code' IN ('sheet_follows', 'sheet_step', 'sheet_held', 'sheet_stands', 'sheet_review', 'sheet_gone',
    'sheet_stays')
  AND (EXISTS (SELECT 1 FROM json_each(labels, '$.privateSources') s
      WHERE 'shl:' || substr(s.value, 9) IN ${REFS} OR 'col:' || substr(s.value, 9) IN ${REFS})
    OR EXISTS (SELECT 1 FROM sheet_links l WHERE ${LINK} IN ${REFS} AND labels ->> '$.spaces[0]' = l.space
      AND l.rel_path <> '' AND instr(body ->> 'text',
        replace(l.rel_path, rtrim(l.rel_path, replace(l.rel_path, '/', '')), '')) > 0)
    -- One that shows what a sheet would change, or what does not go into it, has the values of rows, so it goes with any
    -- row of its tracker.
    OR (body ->> 'code' IN ('sheet_review', 'sheet_gone', 'sheet_stays') AND EXISTS (SELECT 1 FROM json_each(labels, '$.privateSources') s
      JOIN records k ON s.value = 'tracker:' || k.space || '/' || k.collection
      WHERE k.id IN ${REFS} OR EXISTS (SELECT 1 FROM record_history h
        WHERE h.record_id = k.id AND 'rch:' || h.id IN ${REFS})))))`;

/** It stays until the owner was told that it ended. Of one that nobody followed there is nothing to say. */
const ENDED = `last = NULL, wrote = NULL, seen = NULL, state = 'ended',
  why = CASE state WHEN 'known' THEN NULL WHEN 'ended' THEN why ELSE 'gone' END`;
/** Without its words nothing can go on from it. The changes by which its lists came in name the cards that say so. */
const END = `UPDATE sheet_links SET rel_path = '', file_id = iif(account_id IS NULL, NULL, ''), place = '{}',
  columns = '{}', ${ENDED}
  WHERE space || '/' || collection = :key`;
/**
 * Ends the link of this tracker with all that it knew of the lines, as the next step would bring them back. The owner can
 * let it go on from another version of the file, so it stays known which one was dealt with last.
 */
export function endLink(t: Tx, { space, collection }: Row): void {
  t.prepare('DELETE FROM sheet_base WHERE space = ? AND collection = ?').run([
    String(space),
    String(collection),
  ]);
  t.prepare(`UPDATE sheet_links SET ${ENDED} WHERE space = ? AND collection = ?`).run([
    String(space),
    String(collection),
  ]);
  dropAsked(t, `${String(space)}/${String(collection)}`);
}
/** Which rows a card asks about, by their ids. */
const dropAsked = (t: Tx, key: string): void => {
  t.prepare('DELETE FROM meta WHERE key = ?').run([`sheet_gone:${key}`]);
};
/** The same for a link that has such words itself, as in the name of its file. */
export function forgetLink(t: Tx, x: Row): void {
  endLink(t, x);
  t.prepare(END).run({ key: `${String(x['space'])}/${String(x['collection'])}` });
}

/** What a purge takes out of the links, also while their module is off. */
export const sheetLinkRows: RowPlace[] = [
  {
    ...{ name: 'sheet_base.key sheet_base.data sheet_base.was sheet_base.sent sheet_base.marks' },
    ...{ table: 'sheet_base', kind: 'record' },
    ...{ ids: 'shb:', key: 'x.rowid', at: 'x.created_at' },
    title: "'A line of a sheet that is followed'",
    goes: `SELECT 'shb:' || b.rowid AS ref FROM sheet_base b JOIN (${ENDS}) e
             ON e.space = b.space AND e.collection = b.collection`,
    remove: 'DELETE FROM sheet_base WHERE rowid = :key',
  },
  {
    name: 'sheet_links.rel_path sheet_links.file_id sheet_links.place sheet_links.columns',
    table: 'sheet_links',
    ...{ kind: 'record', ids: 'shl:', key: "x.space || '/' || x.collection", at: 'x.created_at' },
    title: "'The sheet that a tracker follows'",
    goes: `SELECT 'shl:' || space || '/' || collection AS ref FROM (${ENDS})`,
    remove(t, keys) {
      const end = t.prepare(END);
      for (const key of keys) {
        end.run({ key });
        dropAsked(t, key);
      }
    },
  },
];
