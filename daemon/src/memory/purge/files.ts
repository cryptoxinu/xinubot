import { existsSync, readFileSync, rmSync, statSync, truncateSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import type { HomeRepo, Rewritten } from '../../bots/home-repo.ts';
import type { Logger } from '../../log.ts';
import type { PlaceItem } from '../../ports.ts';
import { type TaughtBy, skillOf, taskIn, wordsOf } from '../../tasks/purge.ts';
import type { TaskJson } from '../../tasks/schema/types.ts';
import { filesBelow } from '../../store/datadir.ts';
import type { BlobStore, Row, Tx } from '../../store/index.ts';
import { letGoIn } from '../../store/purge.ts';
import { heldBy, readBlob } from '../../tools/stored.ts';
import { holds, plain } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import type { Digest } from './rows.ts';
import { type Finder, LEAST, preview } from './texts.ts';

const LARGEST = 8 * 1024 * 1024;
const REFS = '(SELECT value FROM json_each(?1))';
/** The text of a file, or null for one that holds something else or is too long. */
function textOf(bytes: Uint8Array): string | null {
  if (bytes.length > LARGEST || bytes.subarray(0, 8000).includes(0)) return null;
  return Buffer.from(bytes).toString('utf8');
}

// -- Stored files

export const BLOBS = 'steps.result_blob sessions.prefix_blob sessions.observation_blob blobs/';
export const blobRef = (digest: Digest, sha256: string): string => `blob:${digest(sha256)}`;

/**
 * Which stored files hold the words. `session`: nobody asks for it, or a session
 * is made of it and is written again without them. `inSessions`: looked for in those alone.
 */
export async function searchBlobs(
  read: <T>(fn: (r: Reader) => T) => T,
  blobs: Pick<BlobStore, 'open'>,
  find: Finder,
  digest: Digest,
  inSessions: Finder = () => null,
): Promise<{ item: PlaceItem; session: boolean }[]> {
  const rows = read((r) =>
    r
      .prepare(
        `SELECT sha256, created_at, (refs = 0 AND origin <> 'owner') OR sha256 IN (
           SELECT result_blob FROM steps WHERE result_blob IS NOT NULL
           UNION ALL SELECT prefix_blob FROM sessions
           UNION ALL SELECT observation_blob FROM sessions WHERE observation_blob IS NOT NULL) AS session
         FROM blobs WHERE size <= ? AND media_type NOT GLOB 'image/*' AND media_type NOT GLOB 'audio/*'`,
      )
      .all([LARGEST]),
  );
  const found: { item: PlaceItem; session: boolean }[] = [];
  for (const row of rows) {
    const sha256 = String(row['sha256']);
    const bytes = await readBlob(blobs, sha256).catch(() => null);
    const text = bytes === null ? null : textOf(bytes);
    const hit = find(text) ?? (row['session'] === 1 ? inSessions(text) : null);
    if (hit !== null)
      found.push({
        item: {
          ...{ ref: blobRef(digest, sha256), kind: 'file', at: Number(row['created_at']) },
          preview: hit,
        },
        session: row['session'] === 1,
      });
  }
  return found;
}

/** The sessions of a conversation (?1) that go back to a moment (?2) or beyond. */
const HAD = `WITH had AS (
  SELECT s.id, s.observation_blob, s.started_at FROM sessions s WHERE s.thread_id = ?1 AND s.from_seq <= ifnull((
    SELECT max(seq) FROM events WHERE thread_id = ?1 AND at <= ?2), 0))`;

/**
 * What these uses of a tool have written: the call with its result, and the call as it stood while it waited, which
 * nothing names any more. A model writes the call, so it can say what goes in words of its own.
 */
function callsOf(r: Reader, stepIds: readonly string[]): string[] {
  const steps = r
    .prepare(
      `SELECT started_at, ended_at, result_blob FROM steps
       WHERE id IN ${REFS} AND kind = 'tool' AND result_blob IS NOT NULL ORDER BY started_at`,
    )
    .all([JSON.stringify(stepIds)]);
  const [first] = steps;
  if (first === undefined) return [];
  const drafts = r
    .prepare(
      `SELECT sha256, created_at FROM blobs WHERE refs = 0 AND origin = 'agent' AND media_type = 'application/json'
         AND created_at >= ? ORDER BY created_at`,
    )
    .all([first['started_at'] ?? 0]);
  // Both in the order of time: a draft is of one of them when a step that had begun by then had not ended.
  let [next, until] = [0, 0];
  const waited = drafts.filter((d) => {
    const at = Number(d['created_at']);
    for (; Number(steps[next]?.['started_at'] ?? Infinity) <= at; next += 1)
      until = Math.max(until, Number(steps[next]?.['ended_at'] ?? Infinity));
    return at <= until;
  });
  return [...steps.map((s) => String(s['result_blob'])), ...waited.map((d) => String(d['sha256']))];
}

/**
 * The files that go with these rows: what a named row alone has, and what a model wrote down in each conversation after
 * it had read the item, with the tools it used, since that can say the same in other words. The conversation goes on
 * from its messages.
 */
export function blobsWith(r: Reader, refs: readonly string[], ofRows: readonly string[]): string[] {
  const ids = JSON.stringify(refs);
  const all = (sql: string, args: (string | number)[]): string[] =>
    r
      .prepare(sql)
      .all(args)
      .map((x) => String(x['sha']));
  const alone = all(
    `SELECT sha256 AS sha FROM blobs WHERE refs <= 1 AND (sha256 IN (SELECT value FROM json_each(?2)) OR sha256 IN (
       SELECT j.value ->> 'blob' FROM messages m, json_each(m.blocks) j WHERE m.id IN ${REFS}
       UNION SELECT json_extract(body, '$.blob') FROM cards WHERE id IN ${REFS} AND kind = 'file'))`,
    [ids, JSON.stringify(ofRows)],
  );
  const read = conversations(r, refs).flatMap(({ threadId, since }) =>
    all(
      `${HAD}
       SELECT result_blob AS sha FROM steps WHERE session_id IN (SELECT id FROM had) AND started_at >= ?2
         AND result_blob IS NOT NULL
       UNION SELECT observation_blob FROM had WHERE started_at >= ?2 AND observation_blob IS NOT NULL`,
      [threadId, since],
    ),
  );
  const calls = conversations(r, refs).flatMap(({ threadId, since }) =>
    all(
      `${HAD}
       SELECT id AS sha FROM steps WHERE kind = 'tool' AND started_at >= ?2
         AND run_id IN (SELECT run_id FROM steps WHERE session_id IN (SELECT id FROM had))`,
      [threadId, since],
    ),
  );
  const acted = all(`SELECT step_id AS sha FROM actions WHERE id IN ${REFS}`, [ids]);
  return [...new Set([...alone, ...read, ...callsOf(r, [...calls, ...acted])])];
}

/** Where a model has read the items, and since when. */
export function conversations(r: Reader, refs: readonly string[]): { threadId: string; since: number }[] {
  return r
    .prepare(
      `SELECT thread_id, min(at) AS since FROM (
         SELECT thread_id, created_at AS at FROM messages WHERE id IN ${REFS}
         UNION ALL SELECT r.thread_id, l.created_at FROM recall_log l JOIN runs r ON r.id = l.run_id
           WHERE EXISTS (SELECT 1 FROM json_each(l.items) i WHERE i.value ->> 'ref' IN ${REFS}))
       GROUP BY thread_id`,
    )
    .all([JSON.stringify(refs)])
    .map((x) => ({ threadId: String(x['thread_id']), since: Number(x['since']) }));
}

/**
 * Deletes the files, and says so in the rows that name them. What a step or the opening of a session has kept beside its
 * own file, the whole of a long text or a picture, goes with that, unless something else has it too.
 */
export function removeBlobs(
  t: Tx,
  blobs: Pick<BlobStore, 'erase' | 'readNow'>,
  goes: (sha256: string) => boolean,
  { tombstoneId, log }: { tombstoneId: string; log: Pick<Logger, 'error'> },
): void {
  const gone = `purged:${tombstoneId}`;
  const beside = t
    .prepare(
      `SELECT result_blob AS sha FROM steps WHERE result_blob IS NOT NULL
       UNION ALL SELECT observation_blob FROM sessions WHERE observation_blob IS NOT NULL`,
    )
    .all()
    .map((x) => String(x['sha']))
    .filter(goes)
    .flatMap((sha) => besideOf(blobs, sha, log));
  blobs.erase(t, goes);
  for (const sha of beside) letGoIn(t, sha);
  const left = t
    .prepare('SELECT sha256 FROM blobs WHERE refs = 0 AND sha256 IN (SELECT value FROM json_each(?))')
    .all([JSON.stringify(beside)]);
  const alone = new Set(left.map((x) => String(x['sha256'])));
  if (alone.size > 0) blobs.erase(t, (sha) => alone.has(sha));
  for (const [table, column] of [
    ['steps', 'result_blob'],
    ['sessions', 'prefix_blob'],
    ['sessions', 'observation_blob'],
  ] as const) {
    const set = t.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`);
    const names = t
      .prepare(`SELECT DISTINCT ${column} AS sha FROM ${table} WHERE ${column} IS NOT NULL`)
      .all();
    for (const { sha } of names.filter((x: Row) => goes(String(x['sha'])))) set.run([gone, sha ?? null]);
  }
}

/** A file that is damaged says nothing of what is beside it, and goes all the same. */
function besideOf(blobs: Pick<BlobStore, 'readNow'>, sha256: string, log: Pick<Logger, 'error'>): string[] {
  const bytes = blobs.readNow(sha256);
  if (bytes === null) return [];
  try {
    if (sha256Hex(bytes) !== sha256) throw new Error('the file of a step is damaged');
    return heldBy(JSON.parse(Buffer.from(bytes).toString('utf8')) as Kept);
  } catch (e) {
    log.error('purge.step_file', e);
    return [];
  }
}
type Kept = Parameters<typeof heldBy>[0];

// -- home/ and its history

export const HOME = 'home/ home_paths.path';
export interface HomeHit {
  /**
   * `home:` with a digest of the path: lines of the file. `path:`: its name holds the words, so all of it. With the
   * digest of a folder it is a task, which goes whole with every version of it: one with a hole is none.
   */
  ref: string;
  path: string;
  preview: string;
  /** The versions that hold it, and the lines in them, as digests. */
  versions: string[];
  lines: string[];
}
export const homeRef = (digest: Digest, path: string): string => `home:${digest(path)}`;

/** `tasks`: the owner's words in the tasks that are among the hits, which stand in other places too. `ids`, `folders`: those tasks. */
export async function searchHome(
  home: Pick<HomeRepo, 'versions'>,
  texts: readonly string[],
  find: Finder,
  digest: Digest,
  taught: TaughtBy = { tasks: new Set(), words: [] },
): Promise<{ hits: HomeHit[]; tasks: string[]; ids: string[]; folders: string[] }> {
  const old = [...texts, ...taught.words].map(plain).filter((x) => x.length >= LEAST);
  const hits = new Map<string, HomeHit>();
  const folders = new Map<string, { blobs: string[]; tasks: TaskJson[] }>();
  if (old.length === 0 && taught.tasks.size === 0) return { hits: [], tasks: [], ids: [], folders: [] };
  for await (const { path, blobId, text } of home.versions()) {
    const folder = skillOf(path);
    if (folder !== null) {
      const task = taskIn(path, text);
      const { blobs, tasks } = folders.get(folder) ?? { blobs: [], tasks: [] };
      folders.set(folder, { blobs: [...blobs, blobId], tasks: task === null ? tasks : [...tasks, task] });
    }
    if (find(path) !== null) {
      const ref = `path:${digest(path)}`;
      const hit = hits.get(ref) ?? { ref, path, preview: path, versions: [], lines: [] };
      hits.set(ref, { ...hit, versions: [...hit.versions, blobId] });
    }
    if (find(text) === null && taught.words.length === 0) continue;
    const lines = text.split('\n').filter((line) => old.some((x) => holds(plain(line), x)));
    const [first] = lines;
    // Words that run over the end of a line stand in none.
    if (first === undefined) continue;
    const ref = homeRef(digest, path);
    const hit = hits.get(ref) ?? { ref, path, preview: preview(first), versions: [], lines: [] };
    hits.set(ref, {
      ...hit,
      versions: [...hit.versions, blobId],
      lines: [...new Set([...hit.lines, ...lines.map(digest)])],
    });
  }
  const words: string[] = [];
  const ids: string[] = [];
  const gone: string[] = [];
  for (const [folder, { blobs, tasks }] of folders) {
    const inside = [...hits.values()].filter((h) => h.path.startsWith(`${folder}/`));
    const [first] = tasks;
    if (first === undefined || (inside.length === 0 && !tasks.some((x) => taught.tasks.has(x.id)))) continue;
    for (const h of inside) hits.delete(h.ref);
    const ref = `path:${digest(folder)}`;
    hits.set(ref, {
      ref,
      path: folder,
      // A message that only gave it a new name takes all of it along, and the owner has to know that.
      preview: preview(`The whole task ${first.title}: ${first.when}`),
      versions: blobs,
      lines: [],
    });
    words.push(...tasks.flatMap(wordsOf));
    ids.push(...tasks.map((x) => x.id));
    gone.push(folder);
  }
  return { hits: [...hits.values()], tasks: [...new Set(words)], ids: [...new Set(ids)], folders: gone };
}

/** Writes the history anew without the lines. A version that held the item and has no such line goes whole. */
export async function removeFromHome(
  home: Pick<HomeRepo, 'rebuildHistory'>,
  o: { refs: readonly string[]; objects: readonly string[]; lines: readonly string[]; digest: Digest },
  also: (t: Tx, r: Rewritten) => void,
): Promise<void> {
  const [refs, objects, lines] = [new Set(o.refs), new Set(o.objects), new Set(o.lines)];
  const paths = new Set<string>();
  await home.rebuildHistory(
    (path, blobId, text) => {
      const folder = skillOf(path);
      if (refs.has(`path:${o.digest(path)}`) || (folder !== null && refs.has(`path:${o.digest(folder)}`))) {
        paths.add(path);
        return null;
      }
      if (!objects.has(blobId) && !refs.has(homeRef(o.digest, path))) return text;
      const left = text
        .split('\n')
        .filter((line) => !lines.has(o.digest(line)))
        .join('\n');
      return left === text && objects.has(blobId) ? null : left;
    },
    (t, r) => {
      for (const path of paths) t.prepare('DELETE FROM home_paths WHERE path = ?').run([path]);
      also(t, r);
    },
  );
}

// -- Folders of the data folder

export interface FolderPlace {
  name: string;
  /** Another program may be writing to its files, so they are emptied and stay. */
  emptied?: boolean;
  /** What goes with every purge, as nobody looks into it. */
  always?: RegExp;
}
export const FOLDERS: readonly FolderPlace[] = [
  ...[{ name: 'workspaces/' }, { name: 'quarantine/' }, { name: 'tmp/' }, { name: 'logs/', emptied: true }],
  // A copy of the database from before an update.
  { name: 'previous/', always: /\.db(?:-wal|-shm)?$/ },
];
/** What only clears as a whole, by its own switch. Older backups go by their own clock (L34). */
export const WHOLE = ['profiles/', 'runtimes/', 'vm/', 'backup/', 'restore/', 'house/'];

const filesIn = (root: string, folder: string): string[] =>
  existsSync(join(root, folder))
    ? filesBelow(join(root, folder)).flatMap((f) => (f.isFile ? [f.path] : []))
    : [];
const fileRef = (digest: Digest, root: string, path: string): string =>
  `file:${digest(relative(root, path))}`;

export async function searchFolder(
  root: string,
  p: FolderPlace,
  find: Finder,
  digest: Digest,
): Promise<PlaceItem[]> {
  const found: PlaceItem[] = [];
  for (const path of filesIn(root, p.name)) {
    const { size, mtimeMs } = await stat(path).catch(() => ({ size: Infinity, mtimeMs: 0 }));
    const text = size > LARGEST ? null : textOf(readFileSync(path));
    const hit = find(relative(root, path)) ?? find(text);
    if (hit !== null)
      found.push({ ref: fileRef(digest, root, path), kind: 'file', at: Math.floor(mtimeMs), preview: hit });
  }
  return found;
}
export function removeFiles(root: string, p: FolderPlace, refs: readonly string[], digest: Digest): void {
  const wanted = new Set(refs.filter((x) => x.startsWith('file:')));
  if (wanted.size === 0 && p.always === undefined) return;
  for (const path of filesIn(root, p.name)) {
    if (!wanted.has(fileRef(digest, root, path)) && p.always?.test(path) !== true) continue;
    if (p.emptied === true && statSync(path).size > 0) truncateSync(path);
    else rmSync(path, { force: true });
  }
}
