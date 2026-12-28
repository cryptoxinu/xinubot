import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import { OLD_CHAT } from '../../memory/old-chats.ts';
import { digests } from '../../memory/tombstones.ts';
import type { BlobStore, Tx } from '../../store/index.ts';
import { isOneOf, namesByKey, namesOf } from './chats/begins.ts';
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

/** Close the whole batch before checking which uploads survive. At expiry the
 * sweep ages the bytes from their latest upload, even before another import. */
export function clearArchives(
  t: Tx,
  imports: readonly string[],
  sweepBefore: number | null = null,
): Set<string> {
  const ids = JSON.stringify(imports);
  const rows = t
    .prepare(
      `SELECT id, archive, report ->> '$.dryRun' AS preview FROM imports
       WHERE archive IS NOT NULL AND id IN ${REFS}`,
    )
    .all([ids]);
  t.prepare(`UPDATE imports SET archive = NULL WHERE id IN ${REFS}`).run([ids]);
  // Only archivesWith can use this exact mark. Without a space it cannot identify
  // an earlier assistant, and it gives the preview no way to reopen the upload.
  for (const { id, archive, preview } of rows) {
    if (preview !== 1 || typeof archive !== 'string') continue;
    t.prepare(
      `UPDATE imports SET known_by = json_object('root', ?1) WHERE id = ?2 AND known_by IS NULL
         AND (EXISTS (SELECT 1 FROM imports WHERE archive = ?3)
           OR EXISTS (SELECT 1 FROM blobs WHERE sha256 = ?3
             AND (refs > 0 OR max(created_at, ifnull(let_go_at, 0)) >= ?4)))`,
    ).run([digests(t)(sha256Hex(archive)), String(id), archive, sweepBefore]);
  }
  return new Set(rows.map(({ archive }) => String(archive)));
}
function letGo(t: Tx, blobs: Blobs, imports: readonly string[], matched: readonly string[] = []): void {
  const archives = clearArchives(t, imports);
  for (const archive of matched) archives.add(archive);
  for (const archive of archives) dropArchive(t, blobs, archive);
}

/**
 * Lets go of the archives that nobody waits for: the import is over and no tap can begin another one with what it was
 * given. After a dry run the owner still has the import itself before them, so there it stays its day.
 */
export function settleArchives(t: Tx, blobs: Blobs): void {
  // Earlier confirmations kept the list's input even when only a new count could help.
  // Only the latest attempt decides whether the list still has a retry.
  const finished = t
    .prepare(
      `SELECT l.id FROM imports l JOIN imports c ON c.id = l.report ->> '$.chatsBy'
       WHERE l.kind = 'folder' AND l.archive IS NOT NULL AND l.source_blob IS NOT NULL
         AND l.state <> 'reading' AND c.state <> 'reading' AND c.report ->> '$.chats.needsFolder' = 1`,
    )
    .all();
  for (const { id } of finished) forgetInput(t, blobs, String(id));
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

/** A restored copy may have the messages under other ids. The purge has already recorded their short keys. */
function conversationsOf(r: Reader, refs: readonly string[], tombstoneId: string) {
  // Even when one row still belongs to the named import, the ledger can name others
  // that were restored under a different import. Only this purge's keys belong here.
  const rows = r
    .prepare(
      `SELECT chat, space FROM imported_chats WHERE id IN ${REFS} OR import_id IN ${REFS}
       UNION SELECT key, (SELECT space FROM imported_chats WHERE chat = w.key LIMIT 1)
         FROM (SELECT substr(value, ${OLD_CHAT.length + 1}) AS key FROM json_each(?1)
               WHERE value GLOB '${OLD_CHAT}*') w
       UNION SELECT g.chat, (SELECT space FROM imported_chats
         WHERE chat >= g.chat AND chat < g.chat || 'g' LIMIT 1)
         FROM imported_chats_gone g WHERE g.tombstone_id = ?2`,
    )
    .all([JSON.stringify(refs), tombstoneId]);
  const keys = rows.map((x) => shortOf(String(x['chat'])));
  const spaces = new Set(rows.flatMap(({ space }) => (typeof space === 'string' ? [space] : [])));
  return { keys, spaces };
}

/** The purge removes the rows that place it. Keep their scope on this local tombstone
 * only. Replay on an older database gets its own first look. */
function archiveScope(t: Tx, tombstoneId: string, spaces: ReadonlySet<string>): (space: unknown) => boolean {
  const keyed = digests(t);
  const mark = (space: string): string => keyed('archive space ' + sha256Hex(space));
  const saved = t
    .prepare("SELECT x.value FROM tombstones p, json_each(p.match, '$.archiveSpaces') x WHERE p.id = ?")
    .all([tombstoneId]);
  const scope = new Set(saved.map((row) => String(row['value'])));
  for (const space of spaces) scope.add(mark(space));
  if (scope.size > saved.length)
    t.prepare("UPDATE tombstones SET match = json_set(match, '$.archiveSpaces', json(?)) WHERE id = ?").run([
      JSON.stringify([...scope]),
      tombstoneId,
    ]);
  // Ledger aliases have no message rows of their own. Only an entirely unknown scope covers every space.
  return (space) => typeof space !== 'string' || scope.size === 0 || scope.has(mark(space));
}

/**
 * A matching key identifies the archive itself. An incomplete count only implicates the lists in
 * the affected space. Close every such list for those bytes, including a second count or a dry run.
 */
function archivesHolding(
  r: Reader,
  blobs: Blobs,
  chats: ReadonlySet<string>,
  affected: (space: unknown) => boolean,
) {
  const known = new Set<string>();
  const possible = new Set<string>();
  const local = new Map<string, string>();
  if (chats.size === 0) return { known, ids: [] };
  const reportOf = r.prepare('SELECT report FROM imports WHERE id = ?');
  // A skipped file can have an empty entry in the count or never have reached it at all.
  // Only changed and forgotten conversations were identified before being set aside.
  const rows = r
    .prepare(
      `SELECT id, archive, source_blob, report ->> '$.space' AS space, EXISTS (
         SELECT 1 FROM json_each(i.report, '$.items') x WHERE x.value ->> '$.kind' = 'conversation'
           AND x.value ->> '$.outcome' = 'skipped'
           AND ifnull(x.value ->> '$.reason', '') NOT IN ('changed', 'forgotten')
       ) AS skipped FROM imports i WHERE archive IS NOT NULL`,
    )
    .all();
  for (const { id, archive, source_blob: sha256, space: reported, skipped } of rows) {
    const digest = String(archive);
    if (known.has(digest)) continue;
    const handed = typeof sha256 === 'string' ? handedIn(blobs, sha256) : null;
    const space = handed?.input['space'] ?? reported;
    // A verified key is evidence even when only another key's space survived.
    const inScope = affected(space);
    if (inScope) local.set(String(id), digest);
    const counted = countedIn(handed?.more ?? {});
    let incomplete = skipped === 1 || counted === null || handed?.input['dryRun'] === true;
    for (const file of counted?.values() ?? []) {
      if (file.beyond > 0 || file.unchecked || file.omitted) incomplete = true;
      if (file.chats.some((c) => namesOf(r, c, space).some((n) => chats.has(n)))) {
        known.add(digest);
        break;
      }
    }
    // A completed dry run keeps the archive and report but drops its count.
    if (!known.has(digest)) {
      const report = reportOf.get([String(id)])?.['report'];
      if (typeof report === 'string' && mentions(report, chats)) known.add(digest);
    }
    if (incomplete && inScope) possible.add(digest);
  }
  const ids = [...local].flatMap(([id, digest]) => (possible.has(digest) ? [id] : []));
  return { known, ids };
}

/** The imports that supplied these refs, including a list behind an earlier tap. */
function sourcesOf(r: Reader, refs: readonly string[]): string[] {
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
  return r
    .prepare(
      `WITH lists AS (SELECT id, report ->> '$.chatsBy' AS by FROM imports l WHERE id IN ${REFS}
           OR report ->> '$.chatsBy' IN ${REFS}
           OR EXISTS (SELECT 1 FROM json_each(l.report, '$.chatsWere') w WHERE w.value IN ${REFS}))
       SELECT value AS id FROM json_each(?1) UNION SELECT id FROM lists
       UNION SELECT by FROM lists WHERE by IS NOT NULL`,
    )
    .all([JSON.stringify(these)])
    .map((x) => String(x['id']));
}

/** The stored list also counts conversations that a different import had already kept. */
function mentions(report: string, chats: ReadonlySet<string>): boolean {
  const { items = [] } = JSON.parse(report) as Partial<ImportReport>;
  return items.some((item) =>
    [item.talks, ...(item.of ?? [])].some(
      (talks) => Array.isArray(talks) && talks.some((talk) => isOneOf(chats, talk)),
    ),
  );
}

/** A receipt can expire before the file is swept. Walk the unused files in batches
 * by the blobs_unused index, keeping only exact matches for retained roots. */
function unusedArchives(r: Reader, wanted: Set<string>, roots: Map<string, string>): void {
  const keyed = digests(r);
  const batch = 256;
  const next = r.prepare(
    `SELECT created_at, rowid AS n, sha256 FROM blobs WHERE refs = 0 AND (created_at, rowid) > (?, ?)
     ORDER BY created_at, rowid LIMIT ${batch}`,
  );
  let at = Number.MIN_SAFE_INTEGER;
  let after = 0;
  while (wanted.size > 0) {
    const rows = next.all([at, after]);
    for (const { created_at, n, sha256 } of rows) {
      const archive = String(sha256);
      const root = keyed(sha256Hex(archive));
      if (wanted.delete(root)) roots.set(root, archive);
      at = Number(created_at);
      after = Number(n);
    }
    if (rows.length < batch) break;
  }
}

/** Settlement clears the input and archive. Run.#from keeps a keyed mark of the
 * exact upload in known_by.root. The assistant mark can cover other exports too. */
function archivesWith(
  r: Reader,
  refs: readonly string[],
  chats: ReadonlySet<string>,
  uploads: readonly string[],
): string[] {
  const keyed = digests(r);
  const roots = new Map(uploads.map((archive) => [keyed(sha256Hex(archive)), archive]));
  const sources = JSON.stringify(sourcesOf(r, refs));
  const marked = r
    .prepare(
      `SELECT DISTINCT known_by ->> '$.root' AS root FROM imports
       WHERE archive IS NULL AND known_by IS NOT NULL AND (id IN ${REFS} OR ?2 > 0)`,
    )
    .all([sources, chats.size]);
  const wanted = new Set(marked.map(({ root }) => String(root)));
  for (const root of roots.keys()) wanted.delete(root);
  if (wanted.size > 0) unusedArchives(r, wanted, roots);
  const rows = r
    .prepare(
      `SELECT archive, known_by ->> '$.root' AS root, iif(id IN ${REFS}, NULL, report) AS report
       FROM imports WHERE (archive IS NOT NULL AND id IN ${REFS})
         OR (archive IS NULL AND known_by ->> '$.root' IN (SELECT value FROM json_each(?2))
           AND (id IN ${REFS} OR ?3 > 0))`,
    )
    .all([sources, JSON.stringify([...roots.keys()]), chats.size]);
  return rows.flatMap(({ archive, root, report }) => {
    if (typeof archive === 'string') return archive;
    if (typeof report === 'string' && !mentions(report, chats)) return [];
    return roots.get(String(root)) ?? [];
  });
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
export function purgeArchives(t: Tx, blobs: Blobs, refs: readonly string[], tombstoneId: string): void {
  fillArchives(t, blobs);
  const uploads = t
    .prepare('SELECT DISTINCT archive FROM imports WHERE archive IS NOT NULL')
    .all()
    .map((x) => String(x['archive']));
  const { keys, spaces } = conversationsOf(t, refs, tombstoneId);
  const affected = archiveScope(t, tombstoneId, spaces);
  if (uploads.length === 0 && !t.prepare('SELECT 1 FROM blobs WHERE refs = 0 LIMIT 1').get()) return;
  const chats = new Set([...namesByKey(t, keys)].flat(2));
  const { known, ids } = archivesHolding(t, blobs, chats, affected);
  const archives = [...archivesWith(t, refs, chats, uploads), ...known];
  const rows = t
    .prepare(
      `SELECT id, state, report FROM imports
       WHERE archive IN ${REFS} OR id IN (SELECT value FROM json_each(?2))`,
    )
    .all([JSON.stringify(archives), JSON.stringify(ids)]);
  letGo(
    t,
    blobs,
    rows.map((x) => String(x['id'])),
    archives,
  );
  for (const row of rows) {
    const id = String(row['id']);
    if (refs.includes(id)) continue;
    // Even a reader must let go now, or fillArchives can reconnect it to another space's upload on restart.
    forgetInput(t, blobs, id);
    if (row['state'] === 'reading') continue;
    const report = JSON.parse(String(row['report'])) as Partial<ImportReport>;
    if (report.items === undefined) continue;
    t.prepare('UPDATE imports SET report = ? WHERE id = ?').run([
      JSON.stringify({ ...report, items: withPickAgain(report.items) }),
      id,
    ]);
  }
}
