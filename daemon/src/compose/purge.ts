import { ofRunsThatGo } from '../documents/purge.ts';
import type { RowPlace } from '../memory/purge/rows.ts';

/** How the ref of a version begins. The id of its document and its number follow. */
const VERSION = 'dvr:';
/**
 * What a purge takes out of the documents that a bot composed. A document goes as a whole, with all of its versions and
 * the files that were built of them: a version without the one before it says the same again.
 * The versions stand first: gone with their document, they would let go of no file.
 */
export const composeRows: RowPlace[] = [
  {
    ...{ name: 'doc_versions.tree doc_versions.fields doc_versions.findings', table: 'doc_versions' },
    ...{
      kind: 'document',
      ids: VERSION,
      key: "x.doc_id || ':' || x.n",
      at: 'x.created_at',
      blobs: ['sha256'],
    },
    goes: `SELECT '${VERSION}' || doc_id || ':' || n AS ref FROM doc_versions
             WHERE doc_id IN (SELECT value FROM json_each(?1))`,
    remove: "DELETE FROM doc_versions WHERE doc_id || ':' || n = :key",
  },
  {
    ...{ name: 'documents.title documents.template_body documents.form_body', table: 'documents' },
    ...{ kind: 'document', ids: 'doc_', key: 'x.id', at: 'x.created_at', title: 'x.title' },
    blobs: ['form_sha'],
    goes: `${ofRunsThatGo('documents')}
      UNION SELECT doc_id FROM doc_versions
        WHERE '${VERSION}' || doc_id || ':' || n IN (SELECT value FROM json_each(?1))`,
    remove: 'DELETE FROM documents WHERE id = :key',
  },
];
