import { DROP_ENTRIES, ofRunsThatGo, thatGoFrom } from '../documents/purge.ts';
import type { RowPlace } from '../memory/purge/rows.ts';

const REFS = '(SELECT value FROM json_each(?1))';
export const PICTURES_THAT_GO = thatGoFrom('picture_refs', "d.blob = b.value ->> 'blob'");
/** The count stays for the bound of the day. Which picture it was goes with the last one of its space. */
export const UNNAME_READS = `UPDATE picture_reads SET blob = '' WHERE blob = ?1
  AND space NOT IN (SELECT space FROM picture_refs WHERE blob = ?1)`;

const NOTE = "'pnt:' || n.blob || ':' || n.page || ':' || n.copy_version";
/**
 * What a purge takes out of the pictures, also while this module is off (L48, rule 29). While it is on, its own place
 * takes the turn of these. The words and the copy of a picture go with the last one that knows it.
 */
export const pictureRows: RowPlace[] = [
  {
    ...{ name: 'picture_refs.name picture_refs.description', table: 'picture_refs', kind: 'picture' },
    ...{ ids: 'pic_', key: 'x.id', at: 'x.created_at', goes: PICTURES_THAT_GO },
    remove: (t, keys) => {
      const [entries, unname] = [t.prepare(DROP_ENTRIES), t.prepare(UNNAME_READS)];
      const ref = t.prepare('DELETE FROM picture_refs WHERE id = ? RETURNING blob');
      for (const key of keys) {
        entries.run([key]);
        const row = ref.get([key]);
        if (row !== undefined) unname.run([String(row['blob'])]);
      }
    },
  },
  {
    ...{ name: 'blob_notes.text blob_notes.taken_at', table: 'blob_notes', kind: 'picture', ids: 'pnt:' },
    ...{ key: "x.blob || ':' || x.page || ':' || x.copy_version", at: 'x.created_at', blobs: ['copy'] },
    goes: `SELECT ${NOTE} AS ref FROM blob_notes n
             WHERE EXISTS (SELECT 1 FROM picture_refs p WHERE p.blob = n.blob AND p.id IN ${REFS})
               AND NOT EXISTS (SELECT 1 FROM picture_refs p WHERE p.blob = n.blob AND p.id NOT IN ${REFS})`,
    remove: "DELETE FROM blob_notes WHERE blob || ':' || page || ':' || copy_version = :key",
  },
  {
    // The words that a picture was made with go with it, and with the talk in which they were said.
    ...{ name: 'made_pictures.prompt', table: 'made_pictures', kind: 'picture', ids: 'mpc_' },
    ...{ key: 'x.id', at: 'x.created_at' },
    goes: `${ofRunsThatGo('made_pictures')} UNION SELECT id FROM made_pictures WHERE card_id IN ${REFS}`,
    remove: 'DELETE FROM made_pictures WHERE id = :key',
  },
];
