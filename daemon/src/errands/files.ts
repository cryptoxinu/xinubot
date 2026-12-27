import type { Reader } from '../engine/rows.ts';

/**
 * What a file was called when it came into this conversation, with a message or by a choice of the owner on a card, else
 * the start of its digest. Of the cards only one that code has made counts, for a bot calls a file whatever it likes.
 */
export function nameOfFile(r: Reader, threadId: string, sha256: string): string {
  const row = r
    .prepare(
      `SELECT name FROM (
         SELECT 1 AS is_sent, m.n AS at, json_extract(b.value, '$.name') AS name
           FROM messages m, json_each(m.blocks) b
           WHERE m.thread_id = ?1 AND m.blocks LIKE '%"attachment"%' AND json_extract(b.value, '$.blob') = ?2
         UNION ALL
         SELECT 0, c.rowid, json_extract(c.body, '$.name') FROM cards c
           WHERE c.thread_id = ?1 AND c.kind = 'file' AND c.created_by = 'engine'
             AND json_extract(c.body, '$.blob') = ?2)
       ORDER BY is_sent DESC, at DESC LIMIT 1`,
    )
    .get([threadId, sha256]);
  return typeof row?.['name'] === 'string' ? row['name'].slice(0, 300) : sha256.slice(0, 12);
}
