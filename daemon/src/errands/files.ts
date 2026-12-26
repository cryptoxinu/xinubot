import type { Reader } from '../engine/rows.ts';

/** What a file was called when it came into this conversation, else the start of its digest. */
export function nameOfFile(r: Reader, threadId: string, sha256: string): string {
  const row = r
    .prepare(
      `SELECT json_extract(b.value, '$.name') AS name FROM messages m, json_each(m.blocks) b
       WHERE m.thread_id = ? AND m.blocks LIKE '%"attachment"%' AND json_extract(b.value, '$.blob') = ?
       ORDER BY m.created_at DESC LIMIT 1`,
    )
    .get([threadId, sha256]);
  return typeof row?.['name'] === 'string' ? row['name'].slice(0, 300) : sha256.slice(0, 12);
}
