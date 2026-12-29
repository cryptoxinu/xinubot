import type { RowPlace } from '../memory/purge/rows.ts';
import type { Tx } from '../store/index.ts';
import { IS_CHECKPOINT, NOTHING_LEFT } from '../store/purge.ts';

const REFS = '(SELECT value FROM json_each(?1))';
/** The conversation that a reference belongs to, or none: a private one finds its files alone. */
const OWN = "iif(t.private_to IS NULL, '', t.id)";

/**
 * What is known of files that go with these messages and conversations, out of `table`, whose row `d` is of the block `b`
 * when `isOf` holds. A file that came with a message is known where that was said: in its space, or in one private
 * conversation. It stays while another message there still has it, and what another space has read of the same bytes is
 * its own.
 */
export const thatGoFrom = (table: string, isOf: string): string => `
  SELECT id AS ref FROM ${table} WHERE thread_id IN ${REFS}
  UNION SELECT w.id FROM (
    SELECT DISTINCT d.id, d.space, ifnull(d.thread_id, '') AS own, b.value ->> 'blob' AS blob
    FROM messages m JOIN threads t ON t.id = m.thread_id, json_each(m.blocks) b
      JOIN ${table} d ON ${isOf} AND d.space = t.space AND ifnull(d.thread_id, '') = ${OWN}
    WHERE m.id IN ${REFS} OR m.thread_id IN ${REFS}) w
  WHERE NOT EXISTS (
    SELECT 1 FROM messages m JOIN threads t ON t.id = m.thread_id, json_each(m.blocks) b
    WHERE instr(m.blocks, w.blob) > 0 AND b.value ->> 'blob' = w.blob AND t.space = w.space AND ${OWN} = w.own
      AND m.id NOT IN ${REFS} AND t.id NOT IN ${REFS})`;
export const FILES_THAT_GO = thatGoFrom('doc_files', "d.place = 'blob:' || (b.value ->> 'blob')");
/** The entries for the search hold the words of a file, and nobody else takes them out. */
export const DROP_ENTRIES =
  "DELETE FROM chunks WHERE path >= ?1 || '#' AND path < ?1 || '$' AND kind IN ('document', 'pending')";

/**
 * Whether a message still says these bytes (?1) in this space (?2), and in this conversation (?3) or an open one ('').
 * `which`: the messages that are looked at.
 */
export const stillSaid = (which: string): string => `
  SELECT 1 AS n FROM messages m JOIN threads t ON t.id = m.thread_id, json_each(m.blocks) b
  WHERE ${which} AND b.value ->> 'blob' = ?1 AND t.space = ?2 AND ${OWN} = ?3 LIMIT 1`;

/** The messages beside such a row: those of its conversation, or all where that has none. */
const NEAR = `(m.thread_id = e.thread_id OR NOT EXISTS (SELECT 1 FROM messages o WHERE o.thread_id = e.thread_id))`;
/**
 * The rows of this table that go with these messages and conversations: those of their runs. A run without any message, as one that a
 * schedule has started, goes with the last message of its conversation, and with the last one of all where that has none.
 */
export const ofRunsThatGo = (
  table: 'doc_edits' | 'file_jobs' | 'documents' | 'made_pictures' | 'desk_projects' | 'desk_jobs',
): string => `
  SELECT id AS ref FROM ${table} WHERE thread_id IN ${REFS}
    OR run_id IN (SELECT run_id FROM messages WHERE (id IN ${REFS} AND NOT ${IS_CHECKPOINT}) OR thread_id IN ${REFS})
  UNION SELECT e.id FROM ${table} e
  WHERE NOT EXISTS (SELECT 1 FROM messages WHERE run_id = e.run_id)
    AND EXISTS (SELECT 1 FROM messages m WHERE (m.id IN ${REFS} OR m.thread_id IN ${REFS}) AND ${NEAR})
    AND NOT EXISTS (
      SELECT 1 FROM messages m WHERE m.id NOT IN ${REFS} AND m.thread_id NOT IN ${REFS} AND ${NEAR}
        AND m.blocks <> '${NOTHING_LEFT}')`;

/**
 * The changes at a service of which nobody knows what became of them. Without the lines of such a change nobody can look for
 * it any more, so its action goes with them, and stays as one that is not known (CHANGES 1400).
 */
const OPEN_OF_EDITS = `
  SELECT a.id AS ref FROM actions a JOIN doc_edits e ON e.action_id = a.id
  WHERE e.id IN ${REFS} AND a.state IN ('dispatched', 'unconfirmed')`;
/** Edits by which code has written values of these rows of a tracker into a file: with a row, its past or the whole tracker. */
const EDITS_OF_ROWS = `
  SELECT e.id FROM doc_edits e WHERE e.records IS NOT NULL AND EXISTS (
    SELECT 1 FROM json_each(e.records) j WHERE j.value IN ${REFS}
      OR j.value IN (SELECT record_id FROM record_history WHERE 'rch:' || id IN ${REFS})
      OR j.value IN (SELECT id FROM records WHERE 'col:' || space || '/' || collection IN ${REFS}))`;
/** Their runs. The version of the file that such an edit has replaced can say the same as the row. */
export const RUNS_OF_ROWS = `(SELECT run_id FROM doc_edits WHERE id IN (${EDITS_OF_ROWS}))`;

/** Forgets files. The entries for the search hold the words of the file, and nobody else takes them out. */
export function forgetFiles(t: Tx, ids: readonly string[]): void {
  const entries = t.prepare(DROP_ENTRIES);
  const file = t.prepare('DELETE FROM doc_files WHERE id = ?');
  for (const id of ids) for (const s of [entries, file]) s.run([id]);
}

/** An old backup may have only the action of the original edit. Its id alone lasts as long as the repeat. */
export const REPEATED_ACTION = 'doc_repeated:';

/** Before deleting the later conversation, keep the fact of a repeat with the original. No words or ids of the later one. */
export function keepRepeats(t: Tx, ids: readonly string[]): void {
  if (ids.length === 0) return;
  // A backup may predate the send. Only in the current epoch does a missing send time prove it never went out.
  const used = `SELECT j.value FROM doc_edits e, json_each(e.online, '$.again') j
                WHERE e.id IN ${REFS}
                  AND (e.online ->> '$.sentAt' IS NOT NULL OR e.online ->> '$.isFound' = 1
                    OR EXISTS (SELECT 1 FROM actions a WHERE a.id = e.action_id
                      AND a.state IN ('dispatched', 'unconfirmed')
                      AND a.epoch < (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'epoch')))`;
  const refs = JSON.stringify(ids);
  t.prepare(
    `UPDATE doc_edits SET online = json_set(online, '$.isRepeated', json('true'))
     WHERE online IS NOT NULL AND id IN (${used})`,
  ).run([refs]);
  t.prepare(
    `INSERT OR IGNORE INTO meta (key, value, created_at)
     SELECT '${REPEATED_ACTION}' || id, '1', created_at FROM actions WHERE id IN (${used})`,
  ).run([refs]);
}

/**
 * What a purge takes out of the documents, also while this module is off (L45, rule 14). While it is on, its own place for
 * `doc_files` takes the turn of this one, as it also stops a file that is being read just then.
 */
export const documentRows: RowPlace[] = [
  {
    ...{ name: 'doc_files.place doc_files.name', table: 'doc_files', kind: 'document', ids: 'dfl_' },
    ...{ key: 'x.id', at: 'x.created_at', goes: FILES_THAT_GO },
    remove: forgetFiles,
  },
  {
    // The lines of an edit say what stood in a file of the owner, before it and after it.
    ...{
      name: 'doc_edits.path doc_edits.diff doc_edits.earlier doc_edits.online',
      table: 'doc_edits',
      kind: 'document',
    },
    ...{ ids: 'dce_', key: 'x.id', at: 'x.created_at', blobs: ['earlier'] },
    goes: `${ofRunsThatGo('doc_edits')} UNION ${EDITS_OF_ROWS} UNION ${OPEN_OF_EDITS}`,
    remove(t, ids) {
      keepRepeats(t, ids);
      t.prepare(`DELETE FROM doc_edits WHERE id IN ${REFS}`).run([JSON.stringify(ids)]);
    },
  },
];
