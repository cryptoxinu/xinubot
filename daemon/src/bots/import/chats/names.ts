import type { Reader } from '../../../engine/rows.ts';
import type { BlobStore, Row, Tx } from '../../../store/index.ts';
import { forgetInput, handedIn, putInput } from '../handed.ts';
import { renewReport } from '../report-card.ts';
import { LIMITS } from '../sorting.ts';
import { MOST_FILE_NAMES, type ImportReport, type ReportItem, type Talks } from '../types.ts';
import { beginsOf, isOneOf, talkOf } from './begins.ts';
import { type Counted, asCounted, countedIn } from './counted.ts';

/*
 * What a conversation was called stands in the report of the import that has kept it, and in what the first look has
 * counted. It says something of what was in it, so it goes with the conversation. So does the name of its file, once
 * nothing that stood in that file is left.
 */

type Blobs = Pick<BlobStore, 'addRef' | 'dropNow' | 'putIn' | 'readNow'>;
/** So much of old conversations is looked through in one go for the files that they stood in. */
const MOST_LOOKED_THROUGH = 20_000_000;
const REMOVED = 'one that was removed';
const REMOVED_FILE = 'a file whose conversations were removed';

/** The conversations that were removed whole, by their short names, each with the last time that this was done. */
const goneWhole = (r: Reader): Map<string, number> =>
  new Map(
    r
      .prepare(
        `SELECT chat, max(created_at) AS at FROM imported_chats_gone
         WHERE from_position = 0 AND to_position IS NULL GROUP BY chat`,
      )
      .all()
      .map((x) => [String(x['chat']), Number(x['at'])]),
  );
/**
 * In SQL, of an import `i`: since when what it says of files was true. The one that keeps conversations tells of what its
 * list has seen. A folder that is handed over again after a purge is named by the owner, and the report has to say which
 * of its files stayed out.
 */
const SINCE = `min(i.created_at, ifnull((SELECT min(l.created_at) FROM imports l WHERE l.report ->> '$.chatsBy' = i.id
  OR EXISTS (SELECT 1 FROM json_each(l.report, '$.chatsWere') w WHERE w.value = i.id)), i.created_at)) AS since`;
type IsGone = (talks: Talks) => boolean;
/** Whether all of the conversations of a file are gone, and something of that happened since then. */
function goneSince(
  gone: ReadonlyMap<string, number>,
  since: number,
  isAllGone = false,
  earlierKeys: string[] = [],
): IsGone {
  const all = new Set(gone.keys());
  const later = new Set([...gone].filter(([, at]) => at >= since).map(([name]) => name));
  const removed = (talks: string[]): boolean =>
    talks.length > 0 && talks.every((x) => isOneOf(all, x)) && talks.some((x) => isOneOf(later, x));
  // Older versions marked the list gone even when earlier attempts still accounted for some files.
  const whole = earlierKeys.length === 0 ? isAllGone : removed(earlierKeys);
  return (talks) => (talks === 'many' ? whole : removed(talks));
}

/** Without what these conversations were called. */
function withoutNames(item: ReportItem, gone: ReadonlySet<string>): ReportItem {
  const { chats = [], ...rest } = item;
  const { talks } = item;
  const removed = (chat: string): boolean =>
    isOneOf(gone, chat) ||
    (Array.isArray(talks) && talks.some((talk) => talk.startsWith(chat + '.') && isOneOf(gone, talk)));
  const names = chats.filter(([chat]) => removed(chat)).map(([, name]) => JSON.stringify(name));
  if (names.length === 0) return item;
  const left = chats.filter(([chat]) => !removed(chat));
  return {
    ...rest,
    notes: item.notes.map((note) => names.reduce((x, name) => x.replaceAll(name, REMOVED), note)),
    ...(left.length === 0 ? {} : { chats: left }),
  };
}

type Possible = (path?: string, skippedBy?: string) => boolean;
type Budget = { keys: number; comparisons: number; bytes: number };
/**
 * A keep could find a different conversation at a counted path, stored before or since.
 * Even a visible mark recovered from the list is only a candidate. An anonymous
 * opening without a timestamp carries the day of its file, so a surviving one
 * from a different day cannot hold this name open. Otherwise leave it in doubt.
 */
function possibleFiles(t: Tx, space: string, budget: Budget): Possible {
  // A single import id means every possible opening is anonymous and from that tap.
  // Such a key includes its path, so it cannot also come from a file the tap skipped.
  const byDay = new Map<string | undefined, boolean | string>();
  // Keep only keys and day decisions. SQLite checks both byte lengths before
  // reading the text or extracting the first mark from the JSON.
  const openingOf = t.prepare(
    `SELECT c.import_id, c.speaker, c.text, i.said_begins ->> '$[0]' AS opening,
       octet_length(c.text) + octet_length(i.said_begins) AS bytes
     FROM imported_chats c JOIN import_items i ON i.key = c.chat
     WHERE c.chat = ? AND c.space = ? AND c.position = 0
       AND octet_length(c.text) + octet_length(i.said_begins) <= ?`,
  );
  let keys: Row[] | undefined;
  let live: boolean | undefined;
  let exhausted = false;
  return (path, skippedBy) => {
    if (path === undefined) {
      live ??= t.prepare('SELECT 1 FROM imported_chats WHERE space = ? LIMIT 1').get([space]) !== undefined;
      return live;
    }
    const day = path.match(/\d{4}-\d{2}-\d{2}/g)?.at(-1);
    const known = byDay.get(day);
    if (known !== undefined) return known !== false && known !== skippedBy;
    if (exhausted) return true;
    if (keys === undefined) {
      const rows = t
        .prepare('SELECT DISTINCT chat FROM imported_chats WHERE space = ? LIMIT ?')
        .all([space, budget.keys + 1]);
      live = rows.length > 0;
      if (rows.length > budget.keys) {
        budget.keys = 0;
        exhausted = true;
        return true;
      }
      keys = rows;
      budget.keys -= keys.length;
    }
    if (keys.length === 0) return false;
    if (keys.length > budget.comparisons || budget.bytes === 0) return true;
    let only: string | undefined;
    const uncertain = keys.some(({ chat: key }) => {
      budget.comparisons--;
      const row = openingOf.get([String(key), space, Math.min(budget.bytes, LIMITS.file)]);
      if (row === undefined) {
        exhausted = true;
        return true;
      }
      const { speaker, text, opening, bytes } = row;
      budget.bytes -= Number(bytes);
      if (typeof opening !== 'string' || typeof text !== 'string' || text === '') return true;
      if (speaker !== 'owner' && speaker !== 'assistant') return true;
      const chat = { said: [{ who: speaker, text, at: null } as const], dropped: 0 };
      const [first] = beginsOf(t, space, chat, '', [], day);
      const stored = opening.split(':')[0];
      const candidate = first?.split(':')[0];
      if (!stored?.includes('.') || !candidate) return true;
      if (stored.split('.')[0] !== candidate.split('.')[0]) return true;
      if (stored !== candidate) return false;
      only ??= String(row['import_id']);
      return only !== row['import_id'];
    });
    const result = uncertain || (only ?? false);
    byDay.set(day, result);
    return result !== false && result !== skippedBy;
  };
}

/** Without the names of the files of which nothing is left. */
function withoutFiles(item: ReportItem, isGone: IsGone, hasUnseen: boolean, possible?: Possible): ReportItem {
  const { talks, of, ...rest } = item;
  if (of === undefined && talks !== undefined && isGone(talks) && !possible?.(item.source))
    return { ...rest, source: REMOVED_FILE };
  if (of?.some(isGone) !== true) return item;
  // A final "and N more" is a count, never the name of the next file.
  const shown = Math.min(of.length, MOST_FILE_NAMES);
  const notes = item.notes.map((note, n) =>
    n < shown && isGone(of[n] ?? []) && !possible?.(item.source + note) ? REMOVED_FILE : note,
  );
  const isAll = of.every((x, n) => (n < shown ? notes[n] === REMOVED_FILE : isGone(x)));
  if (isAll && !hasUnseen) return { ...rest, notes, source: REMOVED_FILE };
  return notes.every((note, n) => note === item.notes[n]) ? item : { ...item, notes };
}
function inReports(t: Tx, blobs: Blobs, gone: ReadonlyMap<string, number>): void {
  const rows = t
    .prepare(
      `SELECT i.id, i.report, i.source_blob, ${SINCE} FROM imports i WHERE EXISTS (
         SELECT 1 FROM json_each(i.report, '$.items') x WHERE json_type(x.value, '$.chats') = 'array'
           OR json_type(x.value, '$.talks') IS NOT NULL OR json_type(x.value, '$.of') = 'array')`,
    )
    .all();
  const names = new Set(gone.keys());
  const possible = new Map<string, Possible>();
  const budget = { keys: LIMITS.chatCount, comparisons: LIMITS.chatCount, bytes: MOST_LOOKED_THROUGH };
  const put = t.prepare('UPDATE imports SET report = ? WHERE id = ?');
  for (const { id, report, source_blob, since } of rows) {
    const was = JSON.parse(String(report)) as ImportReport & { chatsGone?: boolean; chatsClosed?: boolean };
    const isGone = goneSince(gone, Number(since), was.chatsGone === true, was.earlierKeys);
    // Shared hidden marks stand once per folder, in talks or, once verified
    // on an unread report, in a hidden slot of one sibling.
    const unread = was.earlierKeys !== undefined && was.error !== undefined;
    const waiting = new Set<string>();
    for (const { source, of, talks } of was.items) {
      if (of !== undefined && talks !== undefined && !isGone(talks)) waiting.add(source);
      if (unread && of?.slice(MOST_FILE_NAMES).some((m) => !isGone(m))) waiting.add(source);
    }
    // The tap's keys only cover files it kept. An unknown mark in another group can be
    // an earlier conversation or a late arrival, whether the file name is shown or hidden.
    const keep = was.earlierKeys !== undefined && source_blob === null && was.error === undefined;
    const earlierKeep = keep && !('chatsBy' in was);
    if (earlierKeep && !possible.has(was.space)) possible.set(was.space, possibleFiles(t, was.space, budget));
    const candidates = earlierKeep ? possible.get(was.space) : undefined;
    const items = was.items.map((item) => {
      const covered = was.earlierKeys === undefined || item.outcome === 'proposed';
      const skipped = item.reason === 'changed';
      let check = item.outcome === 'unchanged' ? candidates : undefined;
      if (skipped && candidates) check = (path) => candidates(path, was.importId);
      const shared =
        (item.files ?? 0) > MOST_FILE_NAMES && (waiting.has(item.source) || (skipped && check?.() === true));
      // An unchanged file held something already stored. Once the last possible
      // conversation is gone, a missing assignment need not keep the folder forever.
      const removed: IsGone = (marks) => {
        if (marks !== 'many') return isGone(marks);
        if (skipped || !check || was.chats?.leftOut !== 0) return false;
        if (item.of?.[MOST_FILE_NAMES] !== 'many') return false;
        return item.of.some((m) => m !== 'many' && isGone(m)) && !check();
      };
      return withoutFiles(withoutNames(item, names), covered ? isGone : removed, shared, check);
    });
    const changed = items.some((item, n) => item !== was.items[n]);
    const allGone = isGone('many');
    const update = (was.chatsClosed === true && allGone) || (was.chatsGone === true && !allGone);
    if (!changed && !update) continue;
    const now = { ...was, items };
    if (update) {
      delete now.chatsClosed;
      delete now.chatsGone;
      if (allGone) now.chatsGone = true;
      else now.chatsClosed = true;
    }
    put.run([JSON.stringify(now), String(id)]);
    if (changed) renewReport(t, blobs, now);
  }
}

/** The same without the names of these. Null: it names none of them. */
function unnamed(
  r: Reader,
  counted: Counted,
  gone: ReadonlyMap<string, number>,
  isGone: IsGone,
  space?: unknown,
  earlier?: ReadonlyMap<string, string>,
): Counted | null {
  if (gone.size === 0) return null;
  const names = new Set(gone.keys());
  let isChanged = false;
  const all = [...counted].flatMap(([path, file]) => {
    const { chats, beyond } = file;
    const talks = chats.map((c) => {
      const talk = talkOf(r, c, space);
      // An earlier purge may have cleared the label used to form the last alias.
      if (c.begins !== undefined || c.name !== '') return talk;
      return earlier?.get(keyAndDigest(talk)) ?? talk;
    });
    if (beyond === 0 && isGone(talks)) {
      isChanged = true;
      return [];
    }
    const left = chats.map((c, n) => {
      if (c.name === '' || !isOneOf(names, talks[n] ?? '')) return c;
      isChanged = true;
      return { ...c, name: '' };
    });
    return [[path, { ...file, chats: left }] as const];
  });
  return isChanged ? new Map(all) : null;
}
/** What was counted, as it may be written down now. The files are still named: the purge was before this look at them. */
export const withoutGone = (r: Reader, counted: Counted): Counted =>
  unnamed(r, counted, goneWhole(r), () => false) ?? counted;

/** In a four-field count the short key and the transcript mark survive a change of label. */
const keyAndDigest = (talk: string): string => talk.split('.', 2).join('.');

/** Only a recovered list took its membership directly from this same input. Use the marks
 * themselves, since a grouped report does not display every file name. */
function earlierAliases(report: unknown): Map<string, string> | undefined {
  if (typeof report !== 'string') return undefined;
  const aliases = new Map<string, string>();
  for (const item of (JSON.parse(report) as ImportReport).items) {
    for (const talks of [item.talks, ...(item.of ?? [])]) {
      if (Array.isArray(talks)) for (const talk of talks) aliases.set(keyAndDigest(talk), talk);
    }
  }
  return aliases;
}
/** What was handed over is a file that never changes, so another one takes its place. */
function inHanded(t: Tx, blobs: Blobs, gone: ReadonlyMap<string, number>): void {
  const rows = t
    .prepare(
      `SELECT i.id, i.source_blob, ${SINCE}, iif(json_type(i.report, '$.earlierKeys') = 'array', i.report, NULL) AS earlier
       FROM imports i WHERE i.source_blob IS NOT NULL`,
    )
    .all();
  for (const { id, source_blob: blob, since, earlier } of rows) {
    const handed = handedIn(blobs, String(blob));
    const counted = countedIn(handed?.more ?? {});
    if (handed === null || counted === null) continue;
    const isGone = goneSince(gone, Number(since));
    const left = unnamed(t, counted, gone, isGone, handed.input['space'], earlierAliases(earlier));
    if (left === null) continue;
    const now = putInput(t, blobs, { ...handed, more: { ...handed.more, ...asCounted(left) } });
    t.prepare('UPDATE imports SET source_blob = ? WHERE id = ?').run([now, String(id)]);
    blobs.dropNow(t, String(blob));
  }
}

/**
 * Forgets what the conversations were called that were removed whole, and the files that held nothing else, wherever an
 * import has written it.
 */
export function forgetNames(t: Tx, blobs: Blobs): void {
  const gone = goneWhole(t);
  if (gone.size === 0) return;
  // No tap can begin with such a list any more, so nothing has a use for what it had counted.
  const over = t
    .prepare(
      `SELECT id FROM imports WHERE state <> 'reading' AND source_blob IS NOT NULL
         AND (report ->> '$.chatsGone' = 1 OR report ->> '$.chatsClosed' = 1)`,
    )
    .all();
  for (const { id } of over) forgetInput(t, blobs, String(id));
  // Read the list before removing its file names and membership.
  inHanded(t, blobs, gone);
  inReports(t, blobs, gone);
}
