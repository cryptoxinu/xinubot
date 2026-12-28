import type { BlobStore, Tx } from '../../../store/index.ts';
import { handedIn } from '../handed.ts';
import { earlierCard } from '../report-card.ts';
import { LIMITS } from '../sorting.ts';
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
  let leftOut = 0;
  for (const [path, seen] of counted ?? []) {
    // OldChats.unread does not report files without a counted conversation.
    if (source === 'unread' && seen.chats.length === 0) continue;
    hidden.add(path);
    leftOut += seen.beyond;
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
  type Summary = { tail: Talks[]; shared?: string[]; first: ReportItem; missing?: number };
  const covered = new Map<string, Summary>();
  for (const [folder, { total, first }] of needed) {
    const paths = byFolder.get(folder) ?? [];
    if (paths.length === 0 && (source !== 'unread' || counted === null)) continue;
    if (first.talks !== undefined && source !== 'unread') continue;
    const marks = paths.map(talksOf);
    const complete = paths.length === total;
    // On a keep these are only candidates. Even an unchanged file can be a later arrival.
    if (source === 'keep') {
      if (!complete || first.files !== total + MOST_FILE_NAMES) continue;
      const changed = first.reason === 'changed' && marks.every((m) => m !== 'many' && m.length > 0);
      if (changed || first.outcome === 'unchanged') covered.set(folder, { first, tail: marks });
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
    const missing = marks.includes('many') ? 0 : total - paths.length;
    covered.set(folder, { first, tail, shared, missing });
  }
  return { covered, leftOut };
}

/** An old unread report combined all known hidden marks and used [] for an empty input
 * even when another file was only partly counted. A missing slot on one sibling alone
 * says nothing about the rest. Check the whole folder before dropping any slots. */
function sharedCoverage(report: Earlier, { covered, leftOut }: ReturnType<typeof summaries>) {
  const { items } = report;
  const folders = new Map<string, boolean>();
  // A shortened list could leave an unknown slot even when nothing was left out.
  const uncertain = new Set<string>();
  for (const item of items) {
    const slot = item.of?.[MOST_FILE_NAMES];
    if (slot === 'many' || slot?.length === 0) uncertain.add(item.source);
  }
  for (const { kind, source, files, talks } of items) {
    // Earlier upgrades could have removed every slot. The unread total still
    // records conversations that never fitted in the count.
    if (!uncertain.has(source) && !report.chats?.leftOut) continue;
    if (kind !== 'conversation' || (files ?? 0) <= MOST_FILE_NAMES) continue;
    if (!Array.isArray(talks) || talks.length === 0) continue;
    const summary = covered.get(source);
    folders.set(source, false);
    if (summary === undefined) continue;
    // A purge can shorten the list, but never removes a partly counted file. For
    // an old upgrade, require every omission to be accounted for elsewhere.
    const missing = summary.missing ?? 0;
    if (missing > 0) {
      if (leftOut !== report.chats?.leftOut) continue;
    } else if (summary.tail.some((m) => m === 'many' || m.length === 0)) continue;
    const marks = summary.shared ?? summary.tail.flat();
    const keys = Map.groupBy(talks, shortOf);
    if (marks.every((m) => keys.get(shortOf(m))?.pop() !== undefined)) {
      const extra = talks.length - marks.length;
      folders.set(source, missing > 0 ? extra >= missing : extra === 0);
    }
  }
  return folders;
}

/** An unchanged file could be any conversation already here. Only use the candidates
 * together when they and the visible files account for the entire set of earlier keys.
 * A different stored key in this space could have taken the place of an omitted file. */
function coversEarlier(t: Tx, report: Earlier, of: Talks[]): boolean {
  if (of.some((marks) => marks === 'many' || marks.length === 0)) return false;
  const keys = new Set(of.flat().map(shortOf));
  const sum = report.chats;
  if (sum === undefined || keys.size !== sum.count - sum.kept || keys.size > LIMITS.chatCount) return false;
  const stored = t
    .prepare('SELECT DISTINCT chat FROM imported_chats WHERE space = ? AND import_id <> ? LIMIT ?')
    .all([report.space, report.importId, keys.size + 1]);
  return stored.length === keys.size && stored.every((row) => keys.has(shortOf(String(row['chat']))));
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
  const groups = summaries(report.items, counted, talksOf, origin);
  const sharedFolders = origin === 'unread' ? sharedCoverage(report, groups) : new Map<string, boolean>();
  const items = report.items.map((item): ReportItem => {
    if (item.kind !== 'conversation') return item;
    const complete = sharedFolders.get(item.source);
    if (complete !== undefined && (item.files ?? 0) > MOST_FILE_NAMES && item.of !== undefined) {
      const last = item.of[MOST_FILE_NAMES];
      if (Array.isArray(last) && last.length > 0) return item;
      if (last === 'many' && !complete) return item;
      if (last === undefined && complete && item.talks === undefined) return item;
      const of = item.of.slice(0, MOST_FILE_NAMES);
      // One real tail slot records the folder's proof. No later purge needs to
      // prove it again from a shorter list or from the total for other folders.
      if (complete && Array.isArray(item.talks)) {
        const { talks, ...rest } = item;
        return { ...rest, of: [...of, talks] };
      }
      if (!complete) of.push('many');
      return { ...item, of };
    }
    if (item.talks !== undefined) return item;
    const { source, files } = item;
    const summary = groups.covered.get(source);
    if (upgrade) {
      // Keep every visible mark, even if an earlier purge has since cleared its label.
      if (files === undefined || files <= MOST_FILE_NAMES || item.of === undefined) return item;
      if (origin === 'keep' && item.reason !== 'changed') {
        if (item.outcome !== 'unchanged' || item.of.length <= MOST_FILE_NAMES) return item;
      } else if (summary === undefined || item.of[MOST_FILE_NAMES] !== 'many') return item;
    } else if (item.of !== undefined) return item;
    if (files === undefined) return { ...item, talks: talksOf(source) };
    const of = item.of?.slice(0, MOST_FILE_NAMES) ?? shown(item).map(talksOf);
    if (of.length === files) return { ...item, of };
    if (summary === undefined) {
      // A purge can already have taken the guessed file out of the count.
      if (item.of?.[MOST_FILE_NAMES] === 'many' && item.of.length === MOST_FILE_NAMES + 1) return item;
      return { ...item, of: [...of, 'many'] };
    }
    const { tail, first, shared } = summary;
    if (origin === 'keep') {
      // A changed file could be imported separately later. Keep the counted marks
      // together and require the check for surviving replacements at purge time.
      if (item.reason === 'changed') return { ...item, of, talks: tail.flat() };
      // Older recoveries put the guessed membership in one slot. Keep only verified
      // coverage, once for the whole group, without assigning keys to hidden paths.
      if (coversEarlier(t, report, [...of, ...tail])) return { ...item, of, talks: tail.flat() };
      if (item.of?.[MOST_FILE_NAMES] === 'many' && item.of.length === MOST_FILE_NAMES + 1) return item;
      return { ...item, of: [...of, 'many'] };
    }
    if (item === first && shared?.length) {
      if (origin === 'unread' && tail.length === 0) return { ...item, of: [...of, shared] };
      return { ...item, of: [...of, ...tail], talks: shared };
    }
    if (upgrade && tail.length === 1 && tail[0] === 'many') return item;
    return { ...item, of: [...of, ...tail] };
  });
  if (upgrade && items.every((item, n) => item === report.items[n])) return report;
  return { ...linked, items, earlierKeys: report.earlierKeys ?? keysOf(t, report) };
}

// The earlier writer used 'many' for unresolved conversations as well as for size limits.
// It always gave an omission its own line. After an archive is released only that line remains.
const OMITTED =
  /^I left out (?:one conversation|(?:[2-9]|[1-9]\d+) conversations) because I could not tell which earlier deletions apply$/;

function recoverOmissions(t: Tx, blobs: Pick<BlobStore, 'readNow'>): boolean {
  const rows = t
    .prepare(
      `SELECT report, source_blob FROM imports i WHERE kind = 'folder' AND state <> 'reading'
         AND report ->> '$.chats.leftOut' > 0 AND EXISTS (
           SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'
             AND x.value ->> '$.talks' = 'many' AND json_type(x.value, '$.files') IS NULL)`,
    )
    .all();
  const put = t.prepare('UPDATE imports SET report = ? WHERE id = ?');
  let changed = false;
  for (const row of rows) {
    const report = JSON.parse(String(row['report'])) as Earlier;
    let counted: Counted | null | undefined;
    const items = report.items.map((item): ReportItem => {
      if (item.kind !== 'conversation' || item.files !== undefined || item.talks !== 'many') return item;
      if (!item.notes.some((note) => OMITTED.test(note))) {
        if (counted === undefined) counted = countOf(t, report, row['source_blob'], blobs);
        const seen = counted?.get(item.source);
        if (!seen?.omitted && !seen?.unchecked) return item;
      }
      return { ...item, talks: [] };
    });
    if (items.every((item, n) => item === report.items[n])) continue;
    put.run([JSON.stringify({ ...report, items }), report.importId]);
    changed = true;
  }
  return changed;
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
               AND x.value ->> '$.files' > ?1
               AND ((source_blob IS NULL AND report ->> '$.error' IS NULL AND report ->> '$.chatsBy' IS NULL
                   AND json_type(x.value, '$.talks') IS NULL
                   AND ((x.value ->> '$.outcome' = 'unchanged' AND json_array_length(x.value, '$.of') > ?1)
                     OR (x.value ->> '$.reason' = 'changed' AND x.value ->> ?2 = 'many')))
                 OR (report ->> '$.error' IS NOT NULL AND json_type(x.value, '$.talks') = 'array'
                   AND (x.value ->> ?2 = 'many' OR (report ->> '$.chats.leftOut' > 0
                     AND json_array_length(x.value, '$.of') = ?1)))
                 OR (json_array_length(x.value, '$.of') = ?1 + 1 AND (
                   (report ->> '$.error' IS NOT NULL AND x.value -> ?2 = '[]')
                   OR (json_type(x.value, '$.talks') IS NULL AND x.value ->> ?2 = 'many'
                     AND (source_blob IS NOT NULL OR report ->> '$.error' IS NOT NULL))))))))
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
  return recoverOmissions(t, blobs) || changed;
}
