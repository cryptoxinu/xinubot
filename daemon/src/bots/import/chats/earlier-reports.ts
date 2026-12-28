import type { BlobStore, Tx } from '../../../store/index.ts';
import { handedIn } from '../handed.ts';
import { earlierCard } from '../report-card.ts';
import { MOST_FILE_NAMES, type ImportReport, type ReportItem, type Talks } from '../types.ts';
import { talkOf } from './begins.ts';
import { countedIn } from './counted.ts';
import { shortOf } from './gone.ts';

type Earlier = ImportReport & { chatsBy?: string; chatsWere?: string[] };

/**
 * Before 0176 the list pointed at the tap that kept its conversations. A finished tap let go of the
 * counts, but the keys of what it kept survive even a purge. Without the counts there is no safe way
 * to assign individual keys to paths, so wait for the last conversation of that import.
 */
function filesOf(t: Tx, report: Earlier, blob: unknown, blobs: Pick<BlobStore, 'readNow'>): ReportItem[] {
  const handed = typeof blob === 'string' ? handedIn(blobs, blob) : null;
  const counted = countedIn(handed?.more ?? {});
  const ids = [report.importId, report.chatsBy, ...(report.chatsWere ?? [])];
  const keys = t
    .prepare(
      `SELECT key FROM import_items WHERE proposal_id IS NULL AND import_id IN (SELECT value FROM json_each(?1))
       UNION SELECT chat FROM imported_chats WHERE import_id IN (SELECT value FROM json_each(?1))`,
    )
    .all([JSON.stringify(ids)])
    .map((row) => shortOf(String(row['key'])));
  const talksOf = (path: string): Talks => {
    const seen = counted?.get(path);
    if (seen === undefined) return keys;
    return seen.beyond > 0 ? 'many' : seen.chats.map((c) => talkOf(t, c));
  };
  return report.items.map((item) => {
    if (item.kind !== 'conversation' || item.talks !== undefined || item.of !== undefined) return item;
    if (item.files === undefined) return { ...item, talks: talksOf(item.source) };
    const shown = item.notes.slice(0, Math.min(item.files, MOST_FILE_NAMES));
    const of = shown.map((name) => talksOf(item.source + name));
    if (shown.length < item.files) of.push(keys);
    return { ...item, of };
  });
}

/** Recover links before either the source or the old rendering disappears. No export is opened again. */
export function recoverReports(t: Tx, blobs: Pick<BlobStore, 'readNow'>): boolean {
  const rows = t
    .prepare(
      `SELECT report, source_blob FROM imports i WHERE kind = 'folder' AND state <> 'reading'
         AND known_by IS NULL AND report ->> '$.card' IS NULL AND report ->> '$.found' IS NOT NULL
         AND EXISTS (SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'
           AND json_type(x.value, '$.talks') IS NULL AND json_type(x.value, '$.of') IS NULL)
       ORDER BY created_at, id`,
    )
    .all();
  if (rows.length === 0) return false;
  const put = t.prepare('UPDATE imports SET report = ? WHERE id = ?');
  for (const row of rows) {
    const report = JSON.parse(String(row['report'])) as Earlier;
    const card = earlierCard(t, report);
    const items = filesOf(t, report, row['source_blob'], blobs);
    put.run([JSON.stringify({ ...report, items, card }), report.importId]);
  }
  return true;
}
