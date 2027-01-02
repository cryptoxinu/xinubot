import type { MessageBlock } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';

const wordsOf = (blocks: readonly MessageBlock[]): string =>
  blocks.map((b) => (b.type === 'text' ? b.text : b.type === 'attachment' ? b.name : '')).join('\n');

/** Writes the mirror of a message whose row was just written, under the same rowid. */
export function mirrorMessage(db: SqlDriver, id: string, blocks: readonly MessageBlock[]): void {
  db.prepare('DELETE FROM messages_fts WHERE rowid = (SELECT rowid FROM messages WHERE id = ?)').run([id]);
  db.prepare('INSERT INTO messages_fts (rowid, id, text) SELECT rowid, id, ? FROM messages WHERE id = ?').run(
    [wordsOf(blocks), id],
  );
}

const MIRRORS = ['messages_fts', 'recall_fts', 'telegram_messages_fts'];
/**
 * What was deleted leaves the file too: the free pages, the mirrors and the log. It needs the database for itself. The
 * number of a row that a mirror has is a column, so writing the file again keeps it.
 */
export function compact(db: SqlDriver): void {
  for (const m of MIRRORS) db.exec(`INSERT INTO ${m} (${m}) VALUES ('rebuild')`);
  db.exec('VACUUM');
  db.exec('PRAGMA wal_checkpoint (TRUNCATE)');
}
