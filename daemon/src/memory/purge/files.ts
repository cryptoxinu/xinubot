import {
  type Stats,
  chmodSync,
  createReadStream,
  lstatSync,
  readdirSync,
  rmSync,
  truncateSync,
} from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import type { HomeFile, HomeRepo, HomeView, Rewritten } from '../../bots/home-repo.ts';
import { othersFirst } from '../../clock.ts';
import { wasThereFirst } from '../../engine/rows.ts';
import type { Logger } from '../../log.ts';
import type { PlaceItem } from '../../ports.ts';
import { type TaughtBy, skillOf, taskIn, wordsOf } from '../../tasks/purge.ts';
import type { TaskJson } from '../../tasks/schema/types.ts';
import { filesBelow, isAway } from '../../store/datadir.ts';
import { PART_TYPE } from '../../store/blob-rows.ts';
import { UPLOADED } from '../../store/file-records.ts';
import { CALLED_BY, IS_GUEST } from '../../store/guests.ts';
import type { BlobStore, Row, Tx } from '../../store/index.ts';
import { IS_CHECKPOINT, REMOVED, letGoIn } from '../../store/purge.ts';
import { heldBy } from '../../tools/stored.ts';
import { type Said, ofSpace } from '../forget.ts';
import { placesOf, plain, wordsOnly } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import { BOT, botWithout, textsOfBot, withRightsOf } from './bot-doc.ts';
import { fileNamed, lineIn } from './names.ts';
import type { Digest } from './rows.ts';
import { stillASkill } from './skill-words.ts';
import { type Finder, LEAST, finderOf, isOwnText, preview } from './texts.ts';

/** So much of a file is looked at together, and its end again with what follows: a text can stand across the cut. */
const PIECE = 8 * 1024 * 1024;
const AGAIN = 1024 * 1024;
const REFS = '(SELECT value FROM json_each(?1))';
/** An upload that no message has yet, whoever brought the same bytes first. */
const UNSENT = `(refs = 0 AND sha256 IN (${UPLOADED}))`;
/** The first thing found in the text of a file, however long it is. A file that holds something else has none. */
async function hitIn(file: AsyncIterable<Uint8Array>, find: Finder): Promise<string | null> {
  let held: Uint8Array[] = [];
  let size = 0;
  let isCut = false;
  /** Undefined: it is no text. */
  const look = (): string | null | undefined => {
    const bytes = Buffer.concat(held);
    if (!isCut && bytes.subarray(0, 8000).includes(0)) return undefined;
    const text = bytes.toString('utf8');
    held = [bytes.subarray(-AGAIN)];
    return find(text) ?? (isCut || size >= PIECE ? find(unescaped(text)) : null);
  };
  for await (const part of file) {
    held.push(part);
    size += part.byteLength;
    if (size < PIECE) continue;
    const hit = look();
    if (hit !== null) return hit ?? null;
    [isCut, size] = [true, AGAIN];
    await othersFirst();
  }
  return look() ?? null;
}
const SIGNS: Readonly<Record<string, string>> = { b: ' ', f: ' ', n: '\n', r: ' ', t: ' ' };
/** A piece of JSON is none, so what stands in it is looked for as it was before it was written down. */
const unescaped = (piece: string): string =>
  piece.replace(/\\(?:u([0-9a-f]{4})|(.))/gi, (_, code: string | undefined, sign: string) =>
    code !== undefined ? String.fromCharCode(parseInt(code, 16)) : (SIGNS[sign] ?? sign),
  );

// -- Stored files

export const BLOBS = 'steps.result_blob sessions.prefix_blob sessions.observation_blob blobs/';
export const blobRef = (digest: Digest, sha256: string): string => `blob:${digest(sha256)}`;

/**
 * Which stored files hold the words. `session`: nobody asks for it, or a session
 * is made of it and is written again without them. `inSessions`: looked for in those alone. `closed` is told of one that
 * nobody can read. A damaged one is searched as it is.
 */
export async function searchBlobs(
  read: <T>(fn: (r: Reader) => T) => T,
  blobs: Pick<BlobStore, 'open' | 'readNow'>,
  o: { find: Finder; inSessions?: Finder | undefined; digest: Digest; closed: Told['closed'] },
): Promise<{ item: PlaceItem; session: boolean }[]> {
  const rows = read((r) =>
    r
      .prepare(
        `SELECT sha256, created_at, (refs = 0 AND origin <> 'owner' AND NOT ${UNSENT}) OR sha256 IN (
           SELECT result_blob FROM steps WHERE result_blob IS NOT NULL
           UNION ALL SELECT prefix_blob FROM sessions
           UNION ALL SELECT observation_blob FROM sessions WHERE observation_blob IS NOT NULL) AS session
         FROM blobs WHERE media_type NOT GLOB 'image/*' AND media_type NOT GLOB 'audio/*'
           AND media_type <> '${PART_TYPE}'`,
      )
      .all(),
  );
  const found: { item: PlaceItem; session: boolean }[] = [];
  for (const row of rows) {
    const sha256 = String(row['sha256']);
    const wanted: Finder = (text) =>
      o.find(text) ?? (row['session'] === 1 ? (o.inSessions?.(text) ?? null) : null);
    const hit = await hitIn(blobs.open(sha256), wanted)
      .catch(() => hitIn(asItIs(blobs, sha256), wanted))
      .catch((e: unknown) => {
        o.closed(join('blobs', sha256), e);
        return null;
      });
    if (hit !== null)
      found.push({
        item: {
          ...{ ref: blobRef(o.digest, sha256), kind: 'file', at: Number(row['created_at']) },
          preview: hit,
        },
        session: row['session'] === 1,
      });
  }
  return found;
}
/** The bytes that stand there, whether they are still those of its name or not. Nothing when it is gone. */
// eslint-disable-next-line @typescript-eslint/require-await
async function* asItIs(blobs: Pick<BlobStore, 'readNow'>, sha256: string): AsyncGenerator<Uint8Array> {
  const bytes = blobs.readNow(sha256);
  if (bytes !== null) yield bytes;
}

/** For a step that nobody can name: no number is as high. */
const NO_NUMBER = Number.MAX_SAFE_INTEGER;
/** What came once a model had read an item: by its time (?2), and by the number of the step (?3), as a clock can be put back. */
const SINCE = '(started_at >= ?2 OR rowid >= ?3)';
/** The sessions of a conversation (?1) that go back to a moment (?2) or beyond. */
const HAD = `WITH had AS (
  SELECT s.id, s.observation_blob, s.started_at FROM sessions s WHERE s.thread_id = ?1 AND s.from_seq <= ifnull((
    SELECT max(seq) FROM events WHERE thread_id = ?1 AND at <= ?2), 0))`;

/**
 * What these uses of a tool have written: the call with its result. A model writes the call, so it can say what goes in
 * words of its own.
 */
const callsOf = (r: Reader, stepIds: readonly string[]): string[] =>
  r
    .prepare(
      `SELECT result_blob AS sha FROM steps
       WHERE id IN ${REFS} AND kind = 'tool' AND result_blob IS NOT NULL`,
    )
    .all([JSON.stringify(stepIds)])
    .map((s) => String(s['sha']));

/**
 * The files that go with these rows: what the named rows alone have, and what a model wrote down in each conversation after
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
    `SELECT sha256 AS sha FROM blobs WHERE refs <= max(1, (SELECT count(*) FROM json_each(?2) WHERE value = sha256))
       AND NOT ${UNSENT}
       AND (sha256 IN (SELECT value FROM json_each(?2)) OR sha256 IN (
       SELECT j.value ->> 'blob' FROM messages m, json_each(m.blocks) j WHERE m.id IN ${REFS}
       UNION SELECT json_extract(body, '$.blob') FROM cards WHERE id IN ${REFS} AND kind IN ('file', 'file_handoff')
       UNION SELECT body ->> '$.returned.blob' FROM cards WHERE id IN ${REFS} AND kind = 'file_handoff'
       UNION SELECT body ->> 'digest' FROM cards WHERE id IN ${REFS} AND kind = 'document'
       UNION SELECT ifnull(p.value ->> 'picture', p.value) FROM cards c, json_each(c.body, '$.pages') p
         WHERE c.id IN ${REFS} AND c.kind IN ('redact_review', 'document')))`,
    [ids, JSON.stringify(ofRows)],
  );
  const talks = conversations(r, refs);
  const read = talks.flatMap(({ threadId, since, step }) =>
    all(
      `${HAD}
       SELECT result_blob AS sha FROM steps WHERE session_id IN (SELECT id FROM had) AND ${SINCE}
         AND result_blob IS NOT NULL
       UNION SELECT observation_blob FROM had WHERE observation_blob IS NOT NULL AND (started_at >= ?2 OR EXISTS (
         SELECT 1 FROM steps f WHERE f.rowid = (SELECT min(s.rowid) FROM steps s WHERE s.session_id = had.id)
           AND (f.rowid > ?3 OR f.rowid = ?3 AND f.started_at < ?2)))`,
      [threadId, since, step],
    ),
  );
  const calls = talks.flatMap(({ threadId, since, step }) =>
    all(
      `${HAD}
       SELECT id AS sha FROM steps WHERE kind = 'tool' AND ${SINCE}
         AND run_id IN (SELECT run_id FROM steps WHERE session_id IN (SELECT id FROM had))`,
      [threadId, since, step],
    ),
  );
  const acted = all(`SELECT step_id AS sha FROM actions WHERE id IN ${REFS}`, [ids]);
  return [...new Set([...alone, ...read, ...callsOf(r, [...calls, ...acted])])];
}

/** The first step of a run (`x`) that is so, by its number. */
const firstOf = (run: string, more = ''): string =>
  `(SELECT x.rowid FROM steps x WHERE x.run_id = ${run} ${more} ORDER BY x.n LIMIT 1)`;

/**
 * Where a model has read the items, or was the one who wrote them, and since when: also in a talk that goes on from there,
 * when it left after that, and with a guest who was called into it after that and shown what was said. `step`: the number of
 * the first step after it, since no time says that once the clock was put back. What a run was given counts from its first
 * step on when nothing else says where in the run it came. `message` and `run`, for what is written there with no step of
 * its own: the number of the item when it is a message, and the number of the run that had it when it is none.
 */
export function conversations(
  r: Reader,
  refs: readonly string[],
): { threadId: string; since: number; step: number; message: number; run: number }[] {
  return r
    .prepare(
      `WITH RECURSIVE named (thread_id, at, run, said, step, was_given) AS (
         SELECT m.thread_id, m.created_at, m.run_id, m.n, iif(m.role <> 'bot' AND ${wasThereFirst('m')},
             ${firstOf('m.run_id')}, NULL), m.role <> 'bot'
           FROM messages m WHERE m.id IN ${REFS}
         UNION ALL SELECT r.thread_id, l.created_at, r.id, NULL, NULL, 1 FROM recall_log l JOIN runs r ON r.id = l.run_id
           WHERE EXISTS (SELECT 1 FROM json_each(l.items) i WHERE i.value ->> 'ref' IN ${REFS})
         UNION ALL SELECT d.thread_id, coalesce(m.started_at,
             (SELECT min(s.started_at) FROM steps s WHERE s.run_id = d.run_id), d.created_at), d.run_id, NULL, m.rowid, 1
           FROM drafts d LEFT JOIN steps m ON m.id = (SELECT x.id FROM steps made JOIN steps x ON x.run_id = made.run_id
             WHERE made.id = d.step_id AND x.kind = 'model' AND x.n <= made.n ORDER BY x.n DESC LIMIT 1)
           WHERE d.id IN ${REFS}
         UNION ALL SELECT r.thread_id, s.started_at, r.id, NULL, s.rowid, 0 FROM steps s JOIN runs r ON r.id = s.run_id
           WHERE s.id IN ${REFS}),
       first (thread_id, since, step, said, message, run) AS (SELECT thread_id, min(at),
           min(coalesce(step, ${firstOf('named.run', 'AND x.started_at >= named.at')},
             iif(was_given, ${firstOf('named.run')}, NULL),
             (SELECT min(x.rowid) FROM runs later JOIN steps x ON x.run_id = later.id
               WHERE later.thread_id = named.thread_id AND later.rowid > (SELECT rowid FROM runs WHERE id = named.run)),
             ${NO_NUMBER})),
           -- The last word of a run comes after all of its steps.
           min(coalesce(said, (SELECT max(y.n) FROM messages y WHERE y.run_id = named.run), ${NO_NUMBER})),
           min(coalesce(said, ${NO_NUMBER})),
           min(iif(said IS NULL, (SELECT rowid FROM runs WHERE id = named.run), ${NO_NUMBER}))
         FROM named GROUP BY thread_id),
       had (thread_id, since, step, said, message, run) AS (SELECT * FROM first
       UNION SELECT t.id, t.created_at, 0, 0, 0, 0 FROM had JOIN threads t ON t.forked_from = had.thread_id
         JOIN events e ON e.seq = t.forked_seq LEFT JOIN messages m ON m.id = t.forked_message
         WHERE e.at >= had.since OR m.n >= had.said
       UNION SELECT g.thread_id, g.created_at, 0, 0, 0, 0 FROM had JOIN runs h ON h.thread_id = had.thread_id
         JOIN runs g ON g.parent_id = h.id AND ${IS_GUEST}
         WHERE (SELECT max(s.rowid) FROM steps s WHERE s.run_id = g.id) >= had.step
           OR (SELECT y.n FROM messages y WHERE y.id = ${CALLED_BY}) >= had.said)
       SELECT thread_id, min(since) AS since, min(step) AS step, min(message) AS message, min(run) AS run
         FROM had GROUP BY thread_id`,
    )
    .all([JSON.stringify(refs)])
    .map((x) => ({
      ...{ threadId: String(x['thread_id']), since: Number(x['since']), step: Number(x['step']) },
      ...{ message: Number(x['message']), run: Number(x['run']) },
    }));
}

/**
 * What was written down there between two legs of long work since then, as it can say the same in other words. After a
 * message by its number. What a run was given on its way, or did itself, has none among the messages, so all that this run
 * and later ones wrote down counts.
 */
export const checkpointsWith = (r: Reader, refs: readonly string[]): string[] =>
  conversations(r, refs).flatMap(({ threadId, message, run }) =>
    r
      .prepare(
        `SELECT id FROM messages WHERE thread_id = ?1 AND role = 'system' AND ${IS_CHECKPOINT}
           AND (n >= ?2 OR run_id IN (SELECT id FROM runs WHERE thread_id = ?1 AND rowid >= ?3))
           AND blocks ->> '$[#-1].text' <> ?4`,
      )
      .all([threadId, message, run, REMOVED])
      .map((x) => String(x['id'])),
  );

/**
 * Deletes the files, and says so in the rows that name them. What a step or the opening of a session has kept beside its
 * own file, the whole of a long text or a picture, goes with that, unless something else has it too.
 *
 * What only waits for the sweep goes with every purge: a step that a night has shortened or let go, or a call as it stood
 * while it waited. No row names it, so nobody could say whose it is, and it can hold the item in other words. An upload
 * that the owner has not sent yet stays. A part of one goes, as it says nothing of what it is a part of: its device brings
 * that file again.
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
    .prepare(
      `SELECT sha256 FROM blobs WHERE refs = 0 AND (media_type = '${PART_TYPE}'
         OR NOT ${UNSENT} AND (sha256 IN (SELECT value FROM json_each(?))
         OR origin <> 'owner' AND (let_go_at >= created_at OR media_type = 'application/json')))`,
    )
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

/** A file that is damaged or closed says nothing of what is beside it, and goes all the same. */
function besideOf(blobs: Pick<BlobStore, 'readNow'>, sha256: string, log: Pick<Logger, 'error'>): string[] {
  try {
    const bytes = blobs.readNow(sha256);
    if (bytes === null) return [];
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
  /** The versions that hold it, and the lines in them, as digests. Of `BOT.yaml` its values and remarks. */
  versions: string[];
  lines: string[];
  /** Where a text runs over several lines: how many, and a digest of them together. */
  blocks: string[];
  /** Each line that would go, alone or in a block. */
  all: string[];
  /** Some of it goes with nothing that was named, so the owner is asked. `preview` is the first of that. */
  needsTick: boolean;
  /** The lines that a fact takes along. */
  along: PlaceItem[];
}
export const homeRef = (digest: Digest, path: string): string => `home:${digest(path)}`;
export const pathRef = (digest: Digest, path: string): string => `path:${digest(path)}`;
/** One line of a file, by itself. */
export const lineRef = (digest: Digest, path: string, line: string): string =>
  `${homeRef(digest, path)}:${digest(line)}`;
/** A line or a block of a file as a tombstone has it: the same words in another file are something else. */
export const inFileOf = (h: Pick<HomeHit, 'ref'>, thing: string): string =>
  `${h.ref.slice(h.ref.indexOf(':') + 1)}.${thing}`;
/** The same without the file, which an older tombstone does not name. A line is one digest, a block a number and one. */
export const withoutFile = (thing: string, kind: 'line' | 'block'): string =>
  thing
    .split('.')
    .slice(kind === 'line' ? -1 : -2)
    .join('.');

interface Line {
  raw: string;
  words: string;
}
const lineOf = (raw: string): Line[] => {
  const words = wordsOnly(plain(raw));
  return words === '' ? [] : [{ raw, words }];
};
/** The lines of a file that have words. */
const linesIn = (text: string): Line[] => text.split('\n').flatMap(lineOf);
const blockOf = (digest: Digest, lines: readonly Line[]): string =>
  `${lines.length}.${digest(lines.map((l) => l.words).join(' '))}`;

interface Span {
  from: number;
  to: number;
  /** Its first and its last line have no other words, so nobody else's go with it. */
  isWhole: boolean;
}
/** From which line to which one each of these texts stands. */
function spansOf(lines: readonly Line[], wanted: readonly string[]): Span[] {
  const starts: number[] = [];
  const ends: number[] = [];
  let all = ' ';
  for (const { words } of lines) {
    starts.push(all.length);
    all += `${words} `;
    ends.push(all.length - 1);
  }
  const lineAt = (place: number): number => starts.findLastIndex((s) => s <= place);
  return wanted.flatMap((words) =>
    placesOf(all, words).map((at) => {
      const end = at + words.length;
      const [from, to] = [lineAt(at), lineAt(end - 1)];
      return { from, to, isWhole: starts[from] === at && ends[to] === end };
    }),
  );
}
const isOneLine = (s: Span): boolean => s.from === s.to;
const linesOf = (s: Span): number[] => Array.from({ length: s.to - s.from + 1 }, (_, i) => s.from + i);
const spanRef = (digest: Digest, path: string, some: readonly Line[]): string => {
  const [first, ...more] = some;
  return first !== undefined && more.length === 0
    ? lineRef(digest, path, first.raw)
    : `${homeRef(digest, path)}:${blockOf(digest, some)}`;
};
/** The lines of a file that say this and nothing else, as something that can be named. Null where there are none. */
export function refOfWords(digest: Digest, path: string, text: string, said: string): string | null {
  const lines = linesIn(text);
  const span = spansOf(lines, [wordsOnly(plain(said))]).find((s) => s.isWhole);
  return span === undefined ? null : spanRef(digest, path, lines.slice(span.from, span.to + 1));
}

export interface HomeLine {
  item: PlaceItem;
  path: string;
}
const NONE: TaughtBy = { tasks: new Set(), words: [] };
const NEW_HIT = { versions: [], lines: [], blocks: [], all: [], needsTick: false, along: [] };
const wordsIn = (texts: readonly string[]): string[] =>
  [...new Set(texts.map(plain))].filter((x) => x.length >= LEAST).map(wordsOnly);
/**
 * The files that hold one of these texts, each once, and the lines beside them that only have one of the short ones. Each
 * of those is a thing of its own, so that the owner decides on what they see. A task is one thing, by its folder.
 *
 * A text over several lines takes them only where it is all that they say. Where the first or the last of them has other
 * words too, each is shown by itself. `facts` are short, and what ends one line and begins the next is none: they are
 * looked for in single lines. `along`: the facts that take their lines of a file with them, by its path.
 * `refs`: named already. `tasks`: the owner's words in the tasks among the hits, which stand in other places too. `ids`,
 * `folders`: those tasks.
 */
export async function searchHome(
  home: Pick<HomeRepo, 'versions'>,
  o: {
    texts: readonly string[];
    facts?: readonly string[];
    short: readonly string[];
    taught?: TaughtBy;
    refs?: readonly string[];
    along?: ReadonlyMap<string, { said: readonly Said[]; only: string | null }>;
  },
  digest: Digest,
): Promise<{ hits: HomeHit[]; lines: HomeLine[]; tasks: string[]; ids: string[]; folders: string[] }> {
  const { taught = NONE, refs = [], facts = [], along } = o;
  const texts = [...o.texts, ...taught.words.filter(isOwnText)];
  const short = [...o.short, ...taught.words.filter((x) => !isOwnText(x))];
  const [own, few] = [[...texts, ...facts], short].map((list) => ({
    find: finderOf(list),
    words: wordsIn(list),
  })) as [Sought, Sought];
  const wide = wordsIn(texts.filter(isOwnText));
  const hits = new Map<string, HomeHit>();
  const alone = new Map<string, HomeLine>();
  const folders = new Map<string, Folder>();
  const isNamed = new Set(refs);
  const named = new Set(refs.filter((ref) => ref.startsWith('path:')));
  if (own.words.length + few.words.length + taught.tasks.size + named.size === 0)
    return { hits: [], lines: [], tasks: [], ids: [], folders: [] };
  for await (const { path, blobId, text } of home.versions()) {
    const folder = skillOf(path);
    if (folder !== null) {
      const task = taskIn(path, text);
      const { blobs, tasks } = folders.get(folder) ?? { blobs: [], tasks: [] };
      folders.set(folder, { blobs: [...blobs, blobId], tasks: task === null ? tasks : [...tasks, task] });
    }
    const name = pathRef(digest, path);
    if (own.find(path) !== null) {
      const hit = hits.get(name) ?? { ...NEW_HIT, ref: name, path, preview: path, needsTick: true };
      hits.set(name, { ...hit, versions: [...hit.versions, blobId] });
    } else if (few.find(path) !== null)
      alone.set(name, {
        path,
        item: { ref: name, kind: 'file', at: 0, preview: path, title: fileNamed(path) },
      });
    // A text over several lines is in none of them, and `find` looks at the whole.
    const isBot = BOT.test(path);
    const parts = isBot ? textsOfBot(text) : null;
    const whole = parts?.join('\n') ?? text;
    const [hasOwn, hasFew] = [own.find(whole) !== null, few.find(whole) !== null];
    if (!hasOwn && !hasFew) continue;
    const lines = parts?.flatMap(lineOf) ?? linesIn(text);
    const overLines = hasOwn ? spansOf(lines, wide).filter((s) => !isOneLine(s)) : [];
    const spans = [
      ...overLines.filter((s) => s.isWhole),
      ...(hasOwn ? spansOf(lines, own.words).filter(isOneLine) : []),
    ];
    const goes = new Set(spans.flatMap(linesOf));
    const [first] = spans;
    if (first !== undefined) {
      const ref = homeRef(digest, path);
      const some = (s: Span): Line[] => lines.slice(s.from, s.to + 1);
      const shown = (s: Span): string =>
        preview(
          some(s)
            .map((l) => l.raw)
            .join(' '),
        );
      // Of a line that can only be of another space the owner is asked.
      const ofFacts = (along?.get(path)?.said ?? []).flatMap((v) => {
        const isOf = ofSpace(path, text, v.space, along?.get(path)?.only ?? null);
        return spansOf(lines, wordsIn([v.text])).filter(
          (s) => isOneLine(s) && isOf(lines[s.from]?.raw ?? ''),
        );
      });
      const sure = new Set(
        [...ofFacts, ...spans.filter((s) => isNamed.has(spanRef(digest, path, some(s))))].flatMap(linesOf),
      );
      const asks = spans.find((s) => linesOf(s).some((i) => !sure.has(i)));
      const hit = hits.get(ref) ?? { ...NEW_HIT, ref, path, preview: shown(first) };
      const more = hit.needsTick || asks === undefined ? {} : { needsTick: true, preview: shown(asks) };
      const [alike, blocks] = [spans.filter(isOneLine), spans.filter((s) => !isOneLine(s))];
      const digestsOf = (list: Span[]): string[] => list.flatMap(some).map((l) => digest(l.raw));
      hits.set(ref, {
        ...{ ...hit, ...more },
        versions: [...hit.versions, blobId],
        // The values of a bot stand in no order that a file has, so each of them goes by itself.
        lines: [...new Set([...hit.lines, ...digestsOf(isBot ? spans : alike)])],
        blocks: isBot ? [] : [...new Set([...hit.blocks, ...blocks.map((s) => blockOf(digest, some(s)))])],
        all: [...new Set([...hit.all, ...digestsOf(spans)])],
        along: [
          ...new Map(
            [...hit.along, ...ofFacts.flatMap(some).map((l) => lineItem(digest, path, l.raw))].map((i) => [
              i.ref,
              i,
            ]),
          ).values(),
        ],
      });
    }
    const near = [...overLines.filter((s) => !s.isWhole), ...(hasFew ? spansOf(lines, few.words) : [])];
    for (const i of new Set(near.flatMap(linesOf))) {
      const { raw } = lines[i] as Line;
      if (goes.has(i)) continue;
      const item = lineItem(digest, path, raw);
      alone.set(item.ref, { path, item });
    }
  }
  const gone = wholeTasks(folders, { hits, alone }, { digest, taught, named });
  return {
    ...{ hits: [...hits.values()], lines: [...alone.values()].filter((l) => !hits.has(l.item.ref)) },
    ...{ tasks: [...new Set(gone.flatMap((x) => x.tasks.flatMap(wordsOf)))] },
    ...{ ids: [...new Set(gone.flatMap((x) => x.tasks.map((task) => task.id)))] },
    folders: gone.map((x) => x.folder),
  };
}
const lineItem = (digest: Digest, path: string, raw: string): PlaceItem => ({
  ...{ ref: lineRef(digest, path, raw), kind: 'file', at: 0 },
  ...{ preview: preview(raw), title: lineIn(path) },
});
interface Folder {
  blobs: string[];
  tasks: TaskJson[];
}
/** Puts a task in the place of what was found in its folder. With a hole it is none, so it goes whole or not at all. */
function wholeTasks(
  folders: ReadonlyMap<string, Folder>,
  { hits, alone }: { hits: Map<string, HomeHit>; alone: Map<string, HomeLine> },
  o: { digest: Digest; taught: TaughtBy; named: ReadonlySet<string> },
): (Folder & { folder: string })[] {
  const gone: (Folder & { folder: string })[] = [];
  for (const [folder, { blobs, tasks }] of folders) {
    const [first] = tasks;
    if (first === undefined) continue;
    const takeOut = (from: Map<string, { path: string }>): boolean => {
      const inside = [...from].filter(([, x]) => x.path.startsWith(`${folder}/`));
      for (const [ref] of inside) from.delete(ref);
      return inside.length > 0;
    };
    const [isHit, isNear] = [takeOut(hits), takeOut(alone)];
    const ref = pathRef(o.digest, folder);
    // A message that only gave it a new name takes all of it along, and the owner has to know that.
    const shown = preview(`The whole task ${first.title}: ${first.when}`);
    if (isHit || o.named.has(ref) || tasks.some((x) => o.taught.tasks.has(x.id))) {
      hits.set(ref, {
        ...NEW_HIT,
        ...{ ref, path: folder, preview: shown, versions: blobs, needsTick: true },
      });
      gone.push({ folder, blobs, tasks });
    } else if (isNear)
      alone.set(ref, { path: folder, item: { ref, kind: 'file', at: 0, preview: shown, title: A_TASK } });
  }
  return gone;
}
interface Sought {
  find: Finder;
  words: string[];
}
const A_TASK = 'A task';
/** Of a skill. Of these only a task is named whole. */
const FOLDER = /^bots\/[^/]+\/skills\/[^/]+$/;
export const homeItem = (h: HomeHit): PlaceItem => ({
  ...{ ref: h.ref, kind: 'file', at: 0, preview: h.preview },
  title: !h.ref.startsWith('path:') ? lineIn(h.path) : FOLDER.test(h.path) ? A_TASK : fileNamed(h.path),
});

/** An example of how the owner writes is its text. With the head alone it is none, and goes. */
const EXAMPLE = /^owner\/voices\/[^/]+\/exemplars\//;
const HEAD_ALONE = /^---\n(?:(?!---\n)[^\n]*\n)*---\s*$/;

/** What is named of `home/` and its versions, and what goes out of those. */
interface Lines {
  refs: readonly string[];
  objects: readonly string[];
  lines: readonly string[];
  digest: Digest;
}
/** What the owner has ticked in a file: all that was found in it, or single lines and blocks of them, as digests. */
function tickedIn(
  refs: readonly string[],
  digest: Digest,
): (path: string) => { isWhole: boolean; lines: Set<string>; blocks: Set<string> } {
  const all = new Set(refs);
  const some = Map.groupBy(
    refs.filter((x) => LINE.test(x)),
    (x) => x.slice(0, x.lastIndexOf(':')),
  );
  return (path) => {
    const file = homeRef(digest, path);
    const things = some.get(file)?.map((x) => x.slice(file.length + 1)) ?? [];
    return {
      isWhole: all.has(file),
      lines: new Set(things.filter((x) => !x.includes('.'))),
      blocks: new Set(things.filter((x) => x.includes('.'))),
    };
  };
}
/** What a purge takes out of one file, and what one from before knew without its file. */
function takenIn(
  things: readonly string[],
  kind: 'line' | 'block',
  digest: Digest,
): (path: string) => string[] {
  const by = Map.groupBy(things, (x) => x.slice(0, -withoutFile(x, kind).length));
  return (path) =>
    [...(by.get('') ?? []), ...(by.get(`${digest(path)}.`) ?? [])].map((x) => withoutFile(x, kind));
}
/** The files of bots in force that say something else without the lines. */
export function botsWithout(view: HomeView, o: Pick<Lines, 'refs' | 'lines' | 'digest'>): HomeFile[] {
  const ticked = tickedIn(o.refs, o.digest);
  const taken = takenIn(o.lines, 'line', o.digest);
  return view.list('bots').flatMap((path) => {
    const now = BOT.test(path) ? view.read(path) : null;
    if (now === null) return [];
    const { isWhole, lines } = ticked(path);
    const goes = new Set([...(isWhole ? taken(path) : []), ...lines]);
    const text = botWithout(path, now, (x) => goes.has(o.digest(x)));
    return text === now ? [] : [{ path, text }];
  });
}

/**
 * Writes the history anew without the lines. A version that held the item and has no such line goes whole, and of a bot
 * its name and its rights stay.
 */
export async function removeFromHome(
  home: Pick<HomeRepo, 'rebuildHistory'>,
  o: Lines & {
    blocks: readonly string[];
    /** What a version of a file with fields says now; undefined for every other file. */
    says?: (path: string, text: string) => string | null | undefined;
    /** The same of a file that an import wrote in, before anything else is taken out of it. */
    without?: (path: string, text: string) => string | null | undefined;
  },
  also: (t: Tx, r: Rewritten) => void,
): Promise<void> {
  const { digest } = o;
  const [refs, objects] = [new Set(o.refs), new Set(o.objects)];
  const ticked = tickedIn(o.refs, digest);
  const [lines, blocks] = [takenIn(o.lines, 'line', digest), takenIn(o.blocks, 'block', digest)];
  const paths = new Set<string>();
  const [goneWithout, still] = [new Set<string>(), new Set<string>()];
  await home.rebuildHistory(
    (path, blobId, whole) => {
      const kept = o.without?.(path, whole);
      if (kept === null) {
        goneWithout.add(path);
        return null;
      }
      still.add(path);
      const text = kept ?? whole;
      const folder = skillOf(path);
      if (refs.has(pathRef(digest, path)) || (folder !== null && refs.has(pathRef(digest, folder)))) {
        paths.add(path);
        return null;
      }
      const says = o.says?.(path, text);
      if (says === null) return null;
      const now = says ?? text;
      const { isWhole, ...single } = ticked(path);
      // By its path and not by its bytes: another file with the same ones was not named.
      const isAll = says === undefined && isWhole;
      if (!isAll && single.lines.size + single.blocks.size === 0) return now;
      const goes = isAll
        ? {
            lines: new Set([...lines(path), ...single.lines]),
            blocks: new Set([...blocks(path), ...single.blocks]),
          }
        : single;
      const [, slug] = BOT.exec(path) ?? [];
      if (slug !== undefined) {
        const bot = botWithout(path, now, (x) => goes.lines.has(digest(x)));
        return isAll && bot === text && objects.has(blobId) ? withRightsOf(slug, null, text) : bot;
      }
      const left = without(now, digest, goes);
      if (isAll && left === text && objects.has(blobId)) return null;
      if (left !== text && EXAMPLE.test(path) && HEAD_ALONE.test(left)) return null;
      return stillASkill(path, text, left);
    },
    (t, r) => {
      // A name can hold words too. One under which somebody else's version stays is theirs.
      for (const path of [...paths, ...goneWithout.difference(still)])
        t.prepare('DELETE FROM home_paths WHERE path = ?').run([path]);
      also(t, r);
    },
  );
}
const LINE = /^home:[^:]+:/;

/** Where these stand, each with all of its lines. */
function blocksIn<L extends Line>(lines: readonly L[], digest: Digest, blocks: ReadonlySet<string>): L[][] {
  const sizes = [...new Set([...blocks].map((b) => Number(b.split('.')[0])))];
  return sizes.flatMap((size) =>
    lines
      .slice(0, Math.max(0, lines.length - size + 1))
      .map((_, i) => lines.slice(i, i + size))
      .filter((some) => blocks.has(blockOf(digest, some))),
  );
}
/** Whether a text has lines that a purge took out together. */
export const hasBlock = (text: string, digest: Digest, blocks: ReadonlySet<string>): boolean =>
  blocksIn(linesIn(text), digest, blocks).length > 0;

function without(
  text: string,
  digest: Digest,
  o: { lines: ReadonlySet<string>; blocks: ReadonlySet<string> },
): string {
  const all = text.split('\n');
  const lines = all.flatMap((raw, at) => linesIn(raw).map((l) => ({ ...l, at })));
  const goes = new Set(lines.flatMap((l) => (o.lines.has(digest(l.raw)) ? [l.at] : [])));
  for (const block of blocksIn(lines, digest, o.blocks)) for (const l of block) goes.add(l.at);
  return all.filter((_, i) => !goes.has(i)).join('\n');
}

// -- Folders of the data folder

export interface FolderPlace {
  name: string;
  /** Commands work here. They can take away the right to look into a folder or to delete in it, and a purge gives it back. */
  jobs?: true;
  /** Another program may be writing to its files, so they are emptied and stay. */
  emptied?: true;
  /** What goes with every purge, as nobody looks into it. */
  always?: RegExp;
}
export const FOLDERS: readonly FolderPlace[] = [
  ...['workspaces/', 'quarantine/', 'tmp/'].map((name) => ({ name, jobs: true }) as const),
  // Copies for a job that runs. One that loses them ends, and gives out nothing.
  { name: 'work/file-jobs/' },
  // Files between a bot's own Mac and this one, and the names of those that runs have laid down there.
  { name: 'run/mac-files/' },
  { name: 'run/mac-work/' },
  { name: 'logs/', emptied: true },
  // The copy that a daemon works on while an update waits for the owner. It is of use to that one alone.
  { name: 'update/', always: /[/\\]listener[/\\]/ },
];
/**
 * What only clears as a whole, by its own switch. Older backups go by their own clock (L34). The copy of the data from
 * before an update hears of each purge from the ledger, and goes with it, or when the update that needs it is over (L86).
 * A plan sign-in folder clears with its account (a purge takes it; a restore or way-back signs the account out), like
 * `profiles/` (L86). `try/` is no place of memory: `tryModule` ends the whole try-out with every purge (L95).
 */
export const WHOLE = [
  'previous/',
  'profiles/',
  'claude/logins/',
  'runtimes/',
  'backup/',
  'restore/',
  'house/',
  'exports/',
];

/** The disk of a bot's Mac: nobody can look into it, and it is deleted at the Mac alone (R-225, point 4). */
export const LEFT_OUT = ['vm/'];

/** Is told of what a purge cannot do, by its path below the data folder. */
export interface Told {
  /** It cannot be opened or changed. */
  closed: (path: string, error: unknown) => void;
  /** It has more than one name. For a removal: one of them is outside of our folders. */
  linked?: (path: string) => void;
}
const throws: Told = {
  closed: (_, e) => {
    throw e as Error;
  },
};

/** Gives the owner of a folder all rights in it, where a command has taken away one of those that are needed. */
function openUp(p: FolderPlace, folder: string, needed: number): void {
  if (p.jobs !== true) return;
  try {
    const s = lstatSync(folder);
    if (s.isDirectory() && (s.mode & needed) !== needed) chmodSync(folder, 0o700);
  } catch {
    // Whoever goes into the folder next is told why it cannot.
  }
}
const filesIn = (root: string, p: FolderPlace, told: Told): string[] =>
  filesBelow(join(root, p.name), {
    enter: (folder) => openUp(p, folder, 0o500),
    cannot: (folder, e) => told.closed(relative(root, folder), e),
  }).flatMap((f) => (f.isFile ? [f.path] : []));
/**
 * The files of these runs, as `removeFiles` knows them, or those in one folder of each. What is closed is told by the
 * search of the folders.
 */
export function filesOfRuns(root: string, runs: readonly string[], digest: Digest, below = ''): string[] {
  const told = { closed: () => undefined };
  return runs.flatMap((run) =>
    filesIn(root, { name: join('workspaces', run, below), jobs: true }, told).map((path) =>
      fileRef(digest, root, path),
    ),
  );
}
/** By its exact path: a digest of the name itself is the same for two that differ in case or in a quotation mark. */
const fileRef = (digest: Digest, root: string, path: string): string =>
  `file:at:${digest(Buffer.from(relative(root, path)).toString('hex'))}`;
/** As a tombstone or a line of the ledger from before names it. */
const olderRef = (digest: Digest, root: string, path: string): string =>
  `file:${digest(relative(root, path))}`;

/** The run that a path below the data folder belongs to, or null where the path does not say. */
export function runOfPath(path: string): string | null {
  const [folder, name = ''] = path.split(sep);
  if (folder === 'workspaces') return name === '' ? null : name;
  // `BrowserFiles` names a download after its run.
  return folder === 'quarantine' ? (/^run_[0-9A-Z]{26}(?=-)/.exec(name)?.[0] ?? null) : null;
}
/** Every file that a search of the folders can name, by its ref: its path below the data folder. */
export function pathsByRef(root: string, digest: Digest): Map<string, string> {
  const told = { closed: () => undefined };
  return new Map(
    FOLDERS.flatMap((f) => filesIn(root, f, told)).map((path) => [
      fileRef(digest, root, path),
      relative(root, path),
    ]),
  );
}

export async function searchFolder(
  root: string,
  p: FolderPlace,
  find: Finder,
  digest: Digest,
  told: Told = throws,
): Promise<PlaceItem[]> {
  const found: PlaceItem[] = [];
  for (const path of filesIn(root, p, told)) {
    const at = relative(root, path);
    try {
      const { mtimeMs, nlink } = await stat(path);
      const hit = find(at) ?? (await hitIn(createReadStream(path), find));
      if (hit === null) continue;
      if (nlink > 1) told.linked?.(at);
      found.push({
        ...{ ref: fileRef(digest, root, path), kind: 'file', at: Math.floor(mtimeMs), preview: hit },
        title: fileNamed(path),
      });
    } catch (e) {
      // A program may delete its file while we look. One that is there and cannot be read may hold the words.
      if (!isAway(e)) told.closed(at, e);
    }
  }
  return found;
}

export async function removeFiles(
  root: string,
  p: FolderPlace,
  refs: readonly string[],
  digest: Digest,
  told: Told,
): Promise<void> {
  const wanted = new Set(refs.filter((x) => x.startsWith('file:')));
  if (wanted.size === 0 && p.always === undefined) return;
  const isAlsoOutside = namesOutside(root);
  for (const path of filesIn(root, p, told)) {
    const isWanted = [fileRef, olderRef].some((of) => wanted.has(of(digest, root, path)));
    if (!isWanted && p.always?.test(path) !== true) continue;
    const at = relative(root, path);
    try {
      const s = lstatSync(path);
      // To empty it would empty a file of the owner. Without our name for it, it is no file of ours any more.
      const isShared = await isAlsoOutside(s);
      if (isShared) told.linked?.(at);
      if (p.emptied === true && !isShared && emptied(path)) continue;
      openUp(p, dirname(path), 0o700);
      rmSync(path, { force: true });
    } catch (e) {
      if (!isAway(e)) told.closed(at, e);
    }
  }
}
function emptied(path: string): boolean {
  try {
    truncateSync(path);
    return true;
  } catch {
    // Nobody writes to a file that we may not write to either, so it can go instead.
    return false;
  }
}

/** Whether a file has a name that is not in the data folder. A file is judged once, before the first of its names goes. */
function namesOutside(root: string): (s: Stats) => Promise<boolean> {
  const idOf = (s: Stats): string => `${s.dev}:${s.ino}`;
  const judged = new Map<string, boolean>();
  let ours: Map<string, number> | null = null;
  const count = async (): Promise<Map<string, number>> => {
    const names = new Map<string, number>();
    for (const top of readdirSync(root, { withFileTypes: true })) {
      if (!top.isDirectory()) continue;
      for (const { path, isFile } of filesBelow(join(root, top.name), { cannot: () => undefined })) {
        const s = isFile ? lstatSync(path, { throwIfNoEntry: false }) : undefined;
        if (s !== undefined && s.nlink > 1) names.set(idOf(s), (names.get(idOf(s)) ?? 0) + 1);
      }
      await othersFirst();
    }
    return names;
  };
  return async (s) => {
    const known = judged.get(idOf(s));
    if (known !== undefined || s.nlink <= 1) return known ?? false;
    ours ??= await count();
    const is = s.nlink > (ours.get(idOf(s)) ?? 0);
    judged.set(idOf(s), is);
    return is;
  };
}
