import type { BlobStore, Tx } from '../../../store/index.ts';
import { handedIn } from '../handed.ts';
import { earlierCard } from '../report-card.ts';
import { MOST_FILE_NAMES, type ImportReport, type ReportItem, type Talks } from '../types.ts';
import { talkOf } from './begins.ts';
import { type Counted, countedIn } from './counted.ts';
import { shortOf } from './gone.ts';

type Earlier = ImportReport & { chatsBy?: string; chatsWere?: string[] };

const shown = (item: ReportItem): string[] =>
  item.notes.slice(0, Math.min(item.files ?? 0, MOST_FILE_NAMES)).map((name) => item.source + name);

/** Only a tap owns chat keys. A list can also have keys for notes that consisted entirely of secrets. */
function keysOf(t: Tx, { importId, chatsBy, chatsWere = [] }: Earlier): string[] {
  const ids = chatsBy === undefined ? [importId] : [chatsBy, ...chatsWere];
  return t
    .prepare(
      `SELECT key FROM import_items WHERE proposal_id IS NULL AND import_id IN (SELECT value FROM json_each(?1))
       UNION SELECT chat FROM imported_chats WHERE import_id IN (SELECT value FROM json_each(?1))`,
    )
    .all([JSON.stringify(ids)])
    .map((row) => shortOf(String(row['key'])));
}

/** Even a failed tap releases its own input. Its list can still hold the original count for a retry. */
function countOf(t: Tx, report: Earlier, blob: unknown, blobs: Pick<BlobStore, 'readNow'>): Counted | null {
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
  return countedIn(handed?.more ?? {});
}

/** Only a list or an attempt that could not open the folder reports directly from the count. */
function summaries(
  items: ReportItem[],
  counted: Counted | null,
  talksOf: (path: string) => Talks,
  source: 'list' | 'unread' | 'keep',
) {
  const hidden = new Set<string>();
  for (const [path, seen] of counted ?? []) {
    // OldChats.unread does not report files without a counted conversation.
    if (source !== 'unread' || seen.chats.length > 0) hidden.add(path);
  }
  const needed = new Map<string, { total: number; first: ReportItem }>();
  for (const item of items) {
    if (item.kind !== 'conversation') continue;
    if (item.files === undefined) {
      hidden.delete(item.source);
      continue;
    }
    const paths = shown(item);
    for (const path of paths) hidden.delete(path);
    const more = item.files - paths.length;
    if (more <= 0) continue;
    const group = needed.get(item.source) ?? { total: 0, first: item };
    group.total += more;
    needed.set(item.source, group);
  }
  const byFolder = Map.groupBy(hidden, (path) => path.slice(0, path.lastIndexOf('/') + 1));
  const covered = new Map<string, { tail: Talks[]; shared?: string[]; first: ReportItem }>();
  for (const [folder, { total, first }] of needed) {
    const paths = byFolder.get(folder);
    if (paths === undefined || first.talks !== undefined) continue;
    const marks = paths.map(talksOf);
    const complete = paths.length === total;
    // A keep can omit a file and see an arrival in its place. Never assign the remaining
    // paths to a changed group. They can cover an unchanged group as a whole, once per folder.
    if (source === 'keep') {
      if (complete && marks.every((m) => m.length > 0 && m !== 'many')) {
        covered.set(folder, { first, tail: [marks.flat()] });
      }
      continue;
    }
    if (complete && first.files === total + MOST_FILE_NAMES) {
      covered.set(folder, { first, tail: marks });
      continue;
    }
    // After a purge the count can be short. The surviving aliases still belong to the input,
    // even when they cannot account for every file. Store them only once across the folder.
    const tail: Talks[] = [];
    if (marks.some((talks) => talks.length === 0)) tail.push([]);
    else if (!complete || marks.includes('many')) tail.push('many');
    const shared = marks.flatMap((talks) => (talks === 'many' ? [] : talks));
    covered.set(folder, { first, tail, shared });
  }
  return covered;
}

/**
 * Before 0176 the list pointed at the tap that kept its conversations. A finished tap let go of the
 * counts, but the keys of what it kept survive even a purge. Without the counts there is no safe way
 * to assign individual keys to paths, so wait for the last conversation of that import.
 */
function linksOf(t: Tx, report: Earlier, blob: unknown, blobs: Pick<BlobStore, 'readNow'>): Earlier {
  const upgrade = report.earlierKeys !== undefined;
  const card = upgrade ? report.card : earlierCard(t, report);
  const linked = card === undefined ? report : { ...report, card };
  if (!report.items.some((item) => item.kind === 'conversation')) return { ...linked, earlierKeys: [] };
  const counted = countOf(t, report, blob, blobs);
  const talksOf = (path: string): Talks => {
    const seen = counted?.get(path);
    if (seen === undefined || seen.beyond > 0) return 'many';
    return seen.chats.map((c) => talkOf(t, c, report.space));
  };
  const origin = typeof blob === 'string' ? 'list' : report.error === undefined ? 'keep' : 'unread';
  const covered = summaries(report.items, counted, talksOf, origin);
  const items = report.items.map((item): ReportItem => {
    if (item.kind !== 'conversation') return item;
    // A previous recovery shared all surviving marks but also counted an empty file as a vacancy.
    if (origin === 'unread' && item.talks !== undefined && item.of?.[MOST_FILE_NAMES]?.length === 0) {
      return { ...item, of: item.of.slice(0, MOST_FILE_NAMES) };
    }
    if (item.talks !== undefined) return item;
    const { source, files } = item;
    const summary = origin === 'keep' && item.outcome !== 'unchanged' ? undefined : covered.get(source);
    if (upgrade) {
      // Keep every visible mark, even if an earlier purge has since cleared its label.
      if (files === undefined || files <= MOST_FILE_NAMES || summary === undefined) return item;
      if (item.of?.length !== MOST_FILE_NAMES + 1 || item.of[MOST_FILE_NAMES] !== 'many') return item;
    } else if (item.of !== undefined) return item;
    if (files === undefined) return { ...item, talks: talksOf(source) };
    const of = item.of?.slice(0, MOST_FILE_NAMES) ?? shown(item).map(talksOf);
    if (of.length === files) return { ...item, of };
    if (summary === undefined) return { ...item, of: [...of, 'many'] };
    const { tail, first, shared } = summary;
    if (item === first && shared?.length) return { ...item, of: [...of, ...tail], talks: shared };
    if (upgrade && tail.length === 1 && tail[0] === 'many') return item;
    return { ...item, of: [...of, ...tail] };
  });
  if (upgrade && items.every((item, n) => item === report.items[n])) return report;
  return { ...linked, items, earlierKeys: report.earlierKeys ?? keysOf(t, report) };
}

/** Recover links before either the source or the old rendering disappears. No export is opened again. */
export function recoverReports(t: Tx, blobs: Pick<BlobStore, 'readNow'>): boolean {
  const rows = t
    .prepare(
      `SELECT report, source_blob FROM imports i WHERE kind = 'folder' AND state <> 'reading'
         AND known_by IS NULL AND report ->> '$.found' IS NOT NULL AND json_type(report, '$.items') = 'array'
         AND ((json_type(report, '$.earlierKeys') IS NULL AND report ->> '$.card' IS NULL
           AND (EXISTS (SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'
             AND json_type(x.value, '$.talks') IS NULL AND json_type(x.value, '$.of') IS NULL)
             OR (ifnull(report ->> '$.dryRun', 0) = 0 AND NOT EXISTS (
               SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'))))
           OR (json_type(report, '$.earlierKeys') = 'array' AND EXISTS (
             SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'
               AND x.value ->> '$.files' > ?1 AND json_array_length(x.value, '$.of') = ?1 + 1
               AND ((json_type(x.value, '$.talks') IS NULL AND x.value ->> ?2 = 'many'
                 AND (source_blob IS NOT NULL OR report ->> '$.error' IS NOT NULL
                   OR x.value ->> '$.outcome' = 'unchanged'))
                 OR (report ->> '$.error' IS NOT NULL AND json_type(x.value, '$.talks') = 'array'
                   AND x.value -> ?2 = '[]')))))
       ORDER BY created_at, id`,
    )
    .all([MOST_FILE_NAMES, `$.of[${MOST_FILE_NAMES}]`]);
  let changed = false;
  const put = t.prepare('UPDATE imports SET report = ? WHERE id = ?');
  for (const row of rows) {
    const report = JSON.parse(String(row['report'])) as Earlier;
    const linked = linksOf(t, report, row['source_blob'], blobs);
    if (linked === report) continue;
    put.run([JSON.stringify(linked), report.importId]);
    changed = true;
  }
  return changed;
}
