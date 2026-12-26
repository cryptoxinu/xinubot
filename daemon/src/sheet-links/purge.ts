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

/** It stays without its words until the owner was told that it ended. Of one that nobody followed there is nothing to say. */
const END = `UPDATE sheet_links SET rel_path = '', place = '{}', columns = '{}', fills = '[]', last = NULL,
  seen = NULL, why = iif(state = 'known', NULL, 'gone'), state = 'ended' WHERE space || '/' || collection = :key`;
/** Ends the link of this tracker with all that it knew of the lines, as the next step would bring them back. */
export function endLink(t: Tx, { space, collection }: Row): void {
  t.prepare('DELETE FROM sheet_base WHERE space = ? AND collection = ?').run([
    String(space),
    String(collection),
  ]);
  t.prepare(END).run({ key: `${String(space)}/${String(collection)}` });
}

/** What a purge takes out of the links, also while their module is off. */
export const sheetLinkRows: RowPlace[] = [
  {
    ...{ name: 'sheet_base.key sheet_base.data sheet_base.was', table: 'sheet_base', kind: 'record' },
    ...{ ids: 'shb:', key: 'x.rowid', at: 'x.created_at' },
    title: "'A line of a sheet that is followed'",
    goes: `SELECT 'shb:' || b.rowid AS ref FROM sheet_base b JOIN (${ENDS}) e
             ON e.space = b.space AND e.collection = b.collection`,
    remove: 'DELETE FROM sheet_base WHERE rowid = :key',
  },
  {
    ...{ name: 'sheet_links.rel_path sheet_links.place sheet_links.columns', table: 'sheet_links' },
    ...{ kind: 'record', ids: 'shl:', key: "x.space || '/' || x.collection", at: 'x.created_at' },
    title: "'The sheet that a tracker follows'",
    goes: `SELECT 'shl:' || space || '/' || collection AS ref FROM (${ENDS})`,
    remove: END,
  },
];
