import type { RowPlace } from '../memory/purge/rows.ts';

const KIND = 'document';
const REFS = '(SELECT value FROM json_each(?1))';

/**
 * What a purge takes out of the documents, also while this module is off (L45, rule 14). While it is on, its own place for
 * `doc_files` takes the turn of the first one, as it also stops a file that is being read just then.
 */
export const documentRows: RowPlace[] = [
  {
    ...{ name: 'doc_files.place doc_files.name', table: 'doc_files', kind: KIND, ids: 'dfl_', key: 'x.id' },
    at: 'x.created_at',
    // The files that came with these messages.
    goes: `SELECT id AS ref FROM doc_files WHERE place IN (
             SELECT 'blob:' || (b.value ->> 'blob') FROM messages m, json_each(m.blocks) b
             WHERE m.id IN ${REFS} AND b.value ->> 'type' = 'attachment')`,
    remove: 'DELETE FROM doc_files WHERE id = :key',
  },
  {
    // The lines of an edit say what stood in a file of the owner, before it and after it.
    ...{
      name: 'doc_edits.path doc_edits.diff doc_edits.earlier',
      table: 'doc_edits',
      kind: KIND,
      ids: 'dce_',
    },
    ...{ key: 'x.id', at: 'x.created_at', blobs: ['earlier'] },
    goes: `SELECT id AS ref FROM doc_edits WHERE run_id IN (SELECT run_id FROM messages WHERE id IN ${REFS})`,
    remove: 'DELETE FROM doc_edits WHERE id = :key',
  },
];
