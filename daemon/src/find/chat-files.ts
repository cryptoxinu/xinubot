import { SHOWN } from '../tools/session-search/index.ts';

/**
 * Attachments and file cards by reference. The caller supplies file_threads(id) under its own right to read. A file that came
 * with the name of a model is here too, as the owner looks for theirs: who tells a model asks for whom it is (R-736).
 */
const chatFiles = (name: '->>' | '->'): string => `
  SELECT f.sha256 AS digest, a.value ${name} 'name' AS name, f.media_type, m.created_at AS at, m.thread_id,
      m.role = 'owner' AS is_owners, m.id AS source_id, a.key AS part, NULL AS shown_to
    FROM file_refs f JOIN messages m ON m.id = f.message_id AND m.thread_id = f.thread_id
      JOIN json_each(m.blocks) a
    WHERE m.thread_id IN (SELECT id FROM file_threads)
      AND a.value ->> 'type' = 'attachment' AND a.value ->> 'blob' = f.sha256
      AND a.value ->> 'lost' IS NOT 1 AND ${SHOWN}
  UNION ALL
  SELECT c.body ->> 'blob', c.body ${name} 'name', NULL, c.created_at, c.thread_id, 0,
      c.id, 0, c.body -> '$.device.shownTo'
    FROM cards c WHERE c.kind = 'file' AND c.thread_id IN (SELECT id FROM file_threads)
      AND c.body ->> 'lost' IS NOT 1 AND c.state <> 'lost'`;

export const CHAT_FILES = chatFiles('->>');
/** Keep even a NUL separator escaped until the display name is chosen. */
export const CHAT_FILES_JSON_NAMES = chatFiles('->');
