import type { BlobStore, Tx } from '../../../store/index.ts';
import { handedIn } from '../handed.ts';
import { earlierCard } from '../report-card.ts';
import { MOST_FILE_NAMES, type ImportReport, type Talks } from '../types.ts';
import { talkOf } from './begins.ts';
import { countedIn } from './counted.ts';
import { shortOf } from './gone.ts';

type Earlier = ImportReport & { chatsBy?: string; chatsWere?: string[] };

/**
 * Before 0176 the list pointed at the tap that kept its conversations. A finished tap let go of the
 * counts, but the keys of what it kept survive even a purge. Without the counts there is no safe way
 * to assign individual keys to paths, so wait for the last conversation of that import.
 */
function linksOf(t: Tx, report: Earlier, blob: unknown, blobs: Pick<BlobStore, 'readNow'>): Earlier {
  const card = earlierCard(t, report);
  const linked = card === undefined ? report : { ...report, card };
  if (!report.items.some((item) => item.kind === 'conversation')) return { ...linked, earlierKeys: [] };
  // Even a failed tap releases its own input. Its list can still hold the exact count for a retry.
  const source =
    blob ??
    t
      .prepare(
        `SELECT source_blob FROM imports l WHERE kind = 'folder' AND source_blob IS NOT NULL
           AND report ->> '$.space' = ?2 AND (report ->> '$.chatsBy' = ?1
             OR EXISTS (SELECT 1 FROM json_each(l.report, '$.chatsWere') w WHERE w.value = ?1))`,
      )
      .get([report.importId, report.space])?.['source_blob'];
  const handed = typeof source === 'string' ? handedIn(blobs, source) : null;
  const counted = countedIn(handed?.more ?? {});
  // Only a tap owns chat keys. A list can also have keys for notes that consisted entirely of secrets.
  const { importId, chatsBy, chatsWere = [] } = report;
  const ids = chatsBy === undefined ? [importId] : [chatsBy, ...chatsWere];
  const keys = t
    .prepare(
      `SELECT key FROM import_items WHERE proposal_id IS NULL AND import_id IN (SELECT value FROM json_each(?1))
       UNION SELECT chat FROM imported_chats WHERE import_id IN (SELECT value FROM json_each(?1))`,
    )
    .all([JSON.stringify(ids)])
    .map((row) => shortOf(String(row['key'])));
  // Store the shared fallback once, even for an export with thousands of files.
  const talksOf = (path: string): Talks => {
    const seen = counted?.get(path);
    if (seen === undefined || seen.beyond > 0) return 'many';
    return seen.chats.map((c) => talkOf(t, c, report.space));
  };
  const items = report.items.map((item) => {
    if (item.kind !== 'conversation' || item.talks !== undefined || item.of !== undefined) return item;
    if (item.files === undefined) return { ...item, talks: talksOf(item.source) };
    const shown = item.notes.slice(0, Math.min(item.files, MOST_FILE_NAMES));
    const of = shown.map((name) => talksOf(item.source + name));
    if (shown.length < item.files) of.push('many');
    return { ...item, of };
  });
  return { ...linked, items, earlierKeys: keys };
}

/** Recover links before either the source or the old rendering disappears. No export is opened again. */
export function recoverReports(t: Tx, blobs: Pick<BlobStore, 'readNow'>): boolean {
  const rows = t
    .prepare(
      `SELECT report, source_blob FROM imports i WHERE kind = 'folder' AND state <> 'reading'
         AND json_type(report, '$.earlierKeys') IS NULL
         AND known_by IS NULL AND report ->> '$.card' IS NULL AND report ->> '$.found' IS NOT NULL
         AND json_type(report, '$.items') = 'array'
         AND (EXISTS (SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'
           AND json_type(x.value, '$.talks') IS NULL AND json_type(x.value, '$.of') IS NULL)
           OR (ifnull(report ->> '$.dryRun', 0) = 0 AND NOT EXISTS (
             SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation')))
       ORDER BY created_at, id`,
    )
    .all();
  if (rows.length === 0) return false;
  const put = t.prepare('UPDATE imports SET report = ? WHERE id = ?');
  for (const row of rows) {
    const report = JSON.parse(String(row['report'])) as Earlier;
    const linked = linksOf(t, report, row['source_blob'], blobs);
    put.run([JSON.stringify(linked), report.importId]);
  }
  return true;
}
