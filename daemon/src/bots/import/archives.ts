import type { Reader } from '../../engine/rows.ts';
import { OLD_CHAT } from '../../memory/old-chats.ts';
import { digests } from '../../memory/tombstones.ts';
import type { BlobStore, Row, Tx } from '../../store/index.ts';
import { namesByKey, namesOf } from './chats/begins.ts';
import { countedIn } from './chats/counted.ts';
import { shortOf } from './chats/gone.ts';
import { forgetInput, handedIn } from './handed.ts';
import type { ImportReport, ReportItem } from './types.ts';

/*
 * The archives that were sent for an import. An import names its own (`imports.archive`) for as long as it reads it, or
 * somebody may still ask for what is in it. The file goes when the last one lets go, or at once with a purge.
 */

type Blobs = Pick<BlobStore, 'addRef' | 'dropNow' | 'readNow'>;
const REFS = '(SELECT value FROM json_each(?1))';

/** Deletes an archive now, unless another import waits for it or somebody has the same file elsewhere, as in a chat. */
function dropArchive(t: Tx, blobs: Blobs, sha256: string): void {
  if (t.prepare('SELECT 1 FROM imports WHERE archive = ?').get([sha256]) !== undefined) return;
  if (t.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([sha256]) === undefined) return;
  blobs.addRef(t, sha256);
  blobs.dropNow(t, sha256);
}
function letGo(t: Tx, blobs: Blobs, imports: readonly string[]): void {
  const ids = JSON.stringify(imports);
  const archives = t
    .prepare(`SELECT DISTINCT archive FROM imports WHERE archive IS NOT NULL AND id IN ${REFS}`)
    .all([ids]);
  t.prepare(`UPDATE imports SET archive = NULL WHERE id IN ${REFS}`).run([ids]);
  for (const { archive } of archives) dropArchive(t, blobs, String(archive));
}

/**
 * Lets go of the archives that nobody waits for: the import is over and no tap can begin another one with what it was
 * given. After a dry run the owner still has the import itself before them, so there it stays its day.
 */
export function settleArchives(t: Tx, blobs: Blobs): void {
  const over = t
    .prepare(
      `SELECT id FROM imports WHERE archive IS NOT NULL AND state <> 'reading' AND source_blob IS NULL
         AND ifnull(report ->> '$.dryRun', 0) = 0`,
    )
    .all();
  if (over.length === 0) return;
  letGo(
    t,
    blobs,
    over.map((x) => String(x['id'])),
  );
}

/** What names the archive of an import from before that column. Null: it cannot be read any more. */
function archiveIn(blobs: Blobs, sha256: string): string | null | undefined {
  const handed = handedIn(blobs, sha256);
  if (handed === null) return null;
  const { archive } = handed.input;
  return typeof archive === 'string' ? archive : undefined;
}
/**
 * An import from before the column `archive` (0093) gets its own from what was handed over. No migration can do that, as
 * this stands in a file. When neither can be read any more the import knows no folder: it ends with that word, or its list
 * says it at the tap, and the upload goes with the uploads of its day.
 */
export function fillArchives(t: Tx, blobs: Blobs): void {
  const rows = t
    .prepare(
      "SELECT id, source_blob FROM imports WHERE kind = 'folder' AND archive IS NULL AND source_blob IS NOT NULL",
    )
    .all();
  for (const row of rows) {
    const id = String(row['id']);
    const archive = archiveIn(blobs, String(row['source_blob']));
    // A folder of this Mac.
    if (archive === undefined) continue;
    const isThere =
      archive !== null && t.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([archive]) !== undefined;
    if (isThere) t.prepare('UPDATE imports SET archive = ? WHERE id = ?').run([archive, id]);
    else forgetInput(t, blobs, id);
  }
}

/** In SQL, of a proposal `p`: the import that has asked for it. */
const BROUGHT_BY = "coalesce(p.source ->> '$.importId', p.source ->> '$.sourceId')";

/** What imports have asked for and is named here: itself, as the fact that it became, or by a file that it has written. */
function askedFor(r: Reader, refs: readonly string[]): string[] {
  const ids = JSON.stringify(refs);
  const named = r
    .prepare(
      `SELECT p.id FROM proposals p WHERE ${BROUGHT_BY} GLOB 'imp_*'
         AND (p.id IN ${REFS} OR p.id IN (SELECT source_msg FROM facts WHERE id IN ${REFS}))`,
    )
    .all([ids]);
  const files = new Set(refs.flatMap((ref) => /^(?:home|path):([0-9a-f]+)/.exec(ref)?.[1] ?? []));
  const inIndex = r
    .prepare(`SELECT DISTINCT path FROM chunks WHERE id IN ${REFS} AND kind IN ('note', 'journal')`)
    .all([ids])
    .map((x) => String(x['path']));
  const digest = digests(r);
  for (const path of inIndex) files.add(digest(path));
  const written =
    files.size === 0
      ? []
      : r
          .prepare(
            `SELECT DISTINCT p.id, h.path FROM proposals p JOIN home_changes c ON c.proposal_id = p.id
               JOIN home_paths h ON h.n = c.n WHERE ${BROUGHT_BY} GLOB 'imp_*'`,
          )
          .all()
          .filter((x) => files.has(digest(String(x['path']))));
  return [...new Set([...named, ...written].map((x) => String(x['id'])))];
}

/**
 * A complete count can rule an archive out by key. An unchecked file, an omitted branch or a conversation
 * without room has no key in the count. In that case only a different space rules it out. Read the space
 * before the messages go, and use the report for a dry run that has already let go of its input.
 */
function archivesHolding(r: Reader, blobs: Blobs, refs: readonly string[]): string[] {
  const rows = r
    .prepare(
      `SELECT chat, space FROM imported_chats WHERE id IN ${REFS} OR import_id IN ${REFS}
       UNION SELECT key, (SELECT space FROM imported_chats WHERE chat = w.key LIMIT 1)
         FROM (SELECT substr(value, ${OLD_CHAT.length + 1}) AS key FROM json_each(?1)
               WHERE value GLOB '${OLD_CHAT}*') w`,
    )
    .all([JSON.stringify(refs)]);
  const keys = rows.map((x) => shortOf(String(x['chat'])));
  const chats = new Set([...namesByKey(r, keys)].flat(2));
  if (chats.size === 0) return [];
  // On replay a conversation may already have lost every row that could tell its space.
  const spaces = new Set(rows.map((x) => x['space']));
  const holds = ({ source_blob: sha256, space: reported, skipped }: Row): boolean => {
    const handed = typeof sha256 === 'string' ? handedIn(blobs, sha256) : null;
    const space = handed?.input['space'] ?? reported;
    if (typeof space === 'string' && !spaces.has(null) && !spaces.has(space)) return false;
    if (skipped === 1 || handed === null || handed.input['dryRun'] === true) return true;
    const counted = countedIn(handed.more ?? {});
    if (counted === null) return true;
    for (const file of counted.values()) {
      if (file.beyond > 0 || file.unchecked || file.omitted) return true;
      if (file.chats.some((c) => namesOf(r, c, space).some((n) => chats.has(n)))) return true;
    }
    return false;
  };
  // A file over the entry or size limit never reached the counter.
  return r
    .prepare(
      `SELECT archive, source_blob, report ->> '$.space' AS space, EXISTS (
         SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'
           AND x.value ->> '$.reason' IN ('over_limit', 'too_large', 'unreadable', 'invalid')
       ) AS skipped FROM imports i WHERE archive IS NOT NULL`,
    )
    .all()
    .filter(holds)
    .map((x) => String(x['archive']));
}

/** The archives in which something of these refs stands, of whichever import. */
function archivesWith(r: Reader, blobs: Blobs, refs: readonly string[]): string[] {
  const asked = JSON.stringify(askedFor(r, refs));
  const these = r
    .prepare(
      `SELECT value AS id FROM json_each(?1) WHERE value GLOB 'imp_*'
       UNION SELECT import_id FROM imported_chats WHERE id IN ${REFS} OR '${OLD_CHAT}' || chat IN ${REFS}
       UNION SELECT ${BROUGHT_BY} FROM proposals p WHERE p.id IN (SELECT value FROM json_each(?2))
       UNION SELECT i.id FROM imports i, json_each(i.report, '$.items') x
         WHERE i.archive IS NOT NULL AND x.value ->> '$.proposalId' IN (SELECT value FROM json_each(?2))
       UNION SELECT s.import_id FROM import_parts s, json_each(s.report, '$.items') x
         WHERE x.value ->> '$.proposalId' IN (SELECT value FROM json_each(?2))`,
    )
    .all([JSON.stringify(refs), asked])
    .map((x) => x['id']);
  // A list and the imports that have kept its conversations read the same archive.
  const named = r
    .prepare(
      `WITH lists AS (SELECT id, archive, report ->> '$.chatsBy' AS by FROM imports l WHERE id IN ${REFS}
           OR report ->> '$.chatsBy' IN ${REFS}
           OR EXISTS (SELECT 1 FROM json_each(l.report, '$.chatsWere') w WHERE w.value IN ${REFS}))
       SELECT DISTINCT archive FROM imports WHERE archive IS NOT NULL
         AND (id IN ${REFS} OR id IN (SELECT id FROM lists) OR id IN (SELECT by FROM lists))`,
    )
    .all([JSON.stringify(these)])
    .map((x) => String(x['archive']));
  return [...new Set([...named, ...archivesHolding(r, blobs, refs)])];
}

export const PICK_AGAIN =
  'its archive was deleted with what you had removed, so the folder has to be picked once more for these';
/** Conversations that wait for a tap that can bring them no more. */
export const withPickAgain = (items: readonly ReportItem[]): ReportItem[] =>
  items.map((i) =>
    i.kind === 'conversation' && i.outcome === 'proposed' && !i.notes.includes(PICK_AGAIN)
      ? { ...i, notes: [...i.notes, PICK_AGAIN] }
      : i,
  );

/**
 * A purge of an import, of a conversation or a message, or of a single thing that an import had asked for, takes the
 * archive along, whoever still waits for it: the words stand in it. The lists that would have read it once more say so.
 */
export function purgeArchives(t: Tx, blobs: Blobs, refs: readonly string[]): void {
  fillArchives(t, blobs);
  if (t.prepare('SELECT 1 FROM imports WHERE archive IS NOT NULL').get() === undefined) return;
  const archives = JSON.stringify(archivesWith(t, blobs, refs));
  const rows = t.prepare(`SELECT id, state, report FROM imports WHERE archive IN ${REFS}`).all([archives]);
  letGo(
    t,
    blobs,
    rows.map((x) => String(x['id'])),
  );
  for (const row of rows) {
    const id = String(row['id']);
    // One that is read says it at its end, and of one that goes itself nothing is said.
    if (row['state'] === 'reading' || refs.includes(id)) continue;
    forgetInput(t, blobs, id);
    const report = JSON.parse(String(row['report'])) as Partial<ImportReport>;
    if (report.items === undefined) continue;
    t.prepare('UPDATE imports SET report = ? WHERE id = ?').run([
      JSON.stringify({ ...report, items: withPickAgain(report.items) }),
      id,
    ]);
  }
}
