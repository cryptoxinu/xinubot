import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';
/** The conversation that a reference belongs to, or none: a private one finds its files alone. */
const OWN = "iif(t.private_to IS NULL, '', t.id)";

/**
 * The files that go with these messages and conversations. A file that came with a message is known where that was said:
 * in its space, or in one private conversation. It stays while another message there still has it, and what another space
 * has read of the same bytes is its own.
 */
export const FILES_THAT_GO = `
  SELECT id AS ref FROM doc_files WHERE thread_id IN ${REFS}
  UNION SELECT w.id FROM (
    SELECT DISTINCT d.id, d.space, ifnull(d.thread_id, '') AS own, b.value ->> 'blob' AS blob
    FROM messages m JOIN threads t ON t.id = m.thread_id, json_each(m.blocks) b
      JOIN doc_files d ON d.place = 'blob:' || (b.value ->> 'blob') AND d.space = t.space
        AND ifnull(d.thread_id, '') = ${OWN}
    WHERE m.id IN ${REFS} OR m.thread_id IN ${REFS}) w
  WHERE NOT EXISTS (
    SELECT 1 FROM messages m JOIN threads t ON t.id = m.thread_id, json_each(m.blocks) b
    WHERE instr(m.blocks, w.blob) > 0 AND b.value ->> 'blob' = w.blob AND t.space = w.space AND ${OWN} = w.own
      AND m.id NOT IN ${REFS} AND t.id NOT IN ${REFS})`;

/**
 * What a purge takes out of the documents, also while this module is off (L45, rule 14). While it is on, its own place for
 * `doc_files` takes the turn of this one, as it also stops a file that is being read just then.
 */
export const documentRows: RowPlace[] = [
  {
    ...{ name: 'doc_files.place doc_files.name', table: 'doc_files', kind: 'document', ids: 'dfl_' },
    ...{ key: 'x.id', at: 'x.created_at', goes: FILES_THAT_GO },
    // The entries for the search hold the words of the file, and nobody else takes them out.
    remove: (t, keys) => {
      const entries = t.prepare(
        "DELETE FROM chunks WHERE path >= ?1 || '#' AND path < ?1 || '$' AND kind IN ('document', 'pending')",
      );
      const file = t.prepare('DELETE FROM doc_files WHERE id = ?');
      for (const key of keys) for (const s of [entries, file]) s.run([key]);
    },
  },
];
