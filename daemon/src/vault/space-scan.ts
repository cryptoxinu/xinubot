import { othersFirst } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { SEEN } from '../memory/old-chats.ts';
import { type Finds, isSaid } from '../redact/withheld.ts';
import type { BlobStore, Row, SqlDriver, Store } from '../store/index.ts';
import { heldBy, readBlob } from '../tools/stored.ts';
import type { Reach } from './reach.ts';
import { DRAFT_AT, DRAFT_FILES, OF_DRAFT } from './withdraw-drafts.ts';
import type { OfSpace } from './withdraw-entry.ts';
import { type Found, OF_SPACE } from './withdraw-space.ts';

/*
 * Where in a space the words of a value stand (R-545). It reads a few hundred rows at a time and lets everything else
 * have its turn in between, so a long history holds up nobody.
 */

type Reader = Pick<SqlDriver, 'prepare'>;

interface Texts {
  table: string;
  columns: string[];
  /** When it was written, for words that were ordinary before they were said. */
  at: string;
  /** The conversation. */
  thread: string;
  join?: string;
}
/** For what can still be written anew. */
const LATEST = String(Number.MAX_SAFE_INTEGER);
/** What a run made of a task that the owner taught can be put right until it ends. */
const OF_RUN = {
  ...{ at: `ifnull(r.ended_at, ${LATEST})`, thread: 'r.thread_id' },
  join: 'JOIN runs r ON r.id = x.run_id',
};
const OF_VIEW = { thread: 'v.thread_id', join: 'JOIN views v ON v.id = x.view_id' };
/** Every text of a conversation that a row holds. An event has the whole of a task, and a card what its buttons say. */
const TEXTS: readonly Texts[] = [
  { table: 'events', columns: ['x.payload'], at: 'x.at', thread: 'x.thread_id' },
  { table: 'messages', columns: ['x.blocks'], at: 'x.created_at', thread: 'x.thread_id' },
  { table: 'cards', columns: ['x.body', 'x.fallback'], at: 'x.created_at', thread: 'x.thread_id' },
  { table: 'threads', columns: ['x.title'], at: 'x.created_at', thread: 'x.id' },
  { table: 'views', columns: ['x.title', 'x.name', 'x.body'], at: 'x.created_at', thread: 'x.thread_id' },
  { table: 'view_revs', columns: ['x.body', 'x.change'], at: 'x.created_at', ...OF_VIEW },
  { table: 'view_state', columns: ['x.state'], at: 'x.created_at', ...OF_VIEW },
  { table: 'view_examples', columns: ['x.wish'], at: 'x.created_at', ...OF_VIEW },
  { table: 'task_runs', columns: ['x.plan'], ...OF_RUN },
  {
    ...{ table: 'task_offers', columns: ['x.kind', 'x.fields', 'x.total', 'x.cash', 'x.link'] },
    ...{ at: 'x.seen_at', thread: 'r.thread_id', join: 'JOIN runs r ON r.id = x.run_id' },
  },
  {
    table: 'doc_edits',
    columns: ['x.path', 'x.diff', 'x.online'],
    at: 'x.created_at',
    thread: 'x.thread_id',
  },
  {
    ...{ table: 'drafts', columns: ['x.target', 'x.claims', 'x.lint', 'x.context'] },
    ...{ ...OF_DRAFT, join: 'JOIN drafts d ON d.id = x.id' },
  },
  { table: 'style_events', columns: ['x.diff', 'x.recipients', 'x.lint'], ...OF_DRAFT },
  { table: 'made_pictures', columns: ['x.prompt'], at: 'x.created_at', thread: 'x.thread_id' },
  // Its name is written again whenever the file is read.
  { table: 'doc_files', columns: ['x.place', 'x.name'], at: LATEST, thread: 'x.thread_id' },
  // What a job says of its files is written when it ends.
  {
    ...{ table: 'file_jobs', columns: ['x.args', 'x.checks', 'x.outputs', 'x.fault'] },
    ...{ at: `ifnull(x.ended_at, ${LATEST})`, thread: 'x.thread_id' },
  },
  {
    ...{ table: 'desk_projects', columns: ['x.name', 'x.repository', 'x.hosts'] },
    ...{ at: 'x.created_at', thread: 'x.thread_id' },
  },
  {
    ...{ table: 'desk_jobs', columns: ['x.command', 'x.left_over'] },
    ...{ at: `ifnull(x.ended_at, ${LATEST})`, thread: 'x.thread_id' },
  },
  {
    ...{ table: 'documents', columns: ['x.title', 'x.template_body', 'x.form_body'] },
    ...{ at: 'x.created_at', thread: 'x.thread_id' },
  },
  {
    ...{ table: 'doc_versions', columns: ['x.tree', 'x.fields', 'x.findings'] },
    ...{ at: 'x.created_at', thread: 'd.thread_id', join: 'JOIN documents d ON d.id = x.doc_id' },
  },
  // Another search of the same request writes it again.
  {
    ...{ table: 'find_picks', columns: ['x.request', 'x.words', 'x.candidates', 'x.picked'] },
    ...{ at: LATEST, thread: 'x.thread_id' },
  },
];
const PAGE = 200;
/** So many files are read at once, which is ten times as fast as one after another. */
const AT_ONCE = 16;

/** The files that a conversation keeps: what a step gave, what a session began with, and the texts of its drafts. */
const FILES = `
  SELECT s.result_blob AS blob, r.thread_id AS thread, iif(s.kind = 'model', s.started_at, b.created_at) AS at
    FROM steps s JOIN runs r ON r.id = s.run_id JOIN blobs b ON b.sha256 = s.result_blob
    JOIN threads th ON th.id = r.thread_id WHERE th.space = ?1
  UNION SELECT x.observation_blob, x.thread_id, x.created_at FROM sessions x
    JOIN threads th ON th.id = x.thread_id WHERE th.space = ?1 AND x.observation_blob IS NOT NULL
  ${DRAFT_FILES.map(
    ([table, column, draft]) => `UNION SELECT x.${column}, d.thread_id, ${DRAFT_AT} FROM ${table} x
      JOIN drafts d ON d.id = ${draft} JOIN threads th ON th.id = d.thread_id JOIN blobs b ON b.sha256 = x.${column}
      WHERE th.space = ?1`,
  ).join(' ')}`;

/** A fact in one line, as its value says nothing without what it is the value of. */
const inWords = (json: string, at = ''): string => {
  const [subject, predicate, value] = ['subject', 'predicate', 'value'].map(
    (name) => `json_extract(${json}, '$${at}.${name}')`,
  );
  const words = `${subject} || ' ' || replace(${predicate}, '_', ' ') || ' ' || ${value}`;
  return `iif(json_valid(${json}), ${words}, NULL)`;
};
type MemoryTable = 'proposals' | 'memory_audit' | 'recall_log' | 'facts';
/** What memory keeps of a space beside its conversations. */
const MEMORY: Readonly<
  Record<MemoryTable, { columns: string[]; file?: string; from: string; space: string }>
> = {
  proposals: {
    // The whole of a long one.
    file: 'diff_blob',
    columns: ['x.target', 'x.diff', 'x.source', 'x.change', inWords('x.change')],
    from: `proposals x LEFT JOIN threads th ON th.id = json_extract(x.source, '$.threadId')`,
    space: `ifnull(th.space, json_extract(x.change, '$.space'))`,
  },
  memory_audit: {
    columns: ['x.target', 'x.before', 'x.after', inWords('x.after', '.fact')],
    from: `memory_audit x LEFT JOIN cards c ON c.id = x.target LEFT JOIN runs r ON r.id = x.run_id
           LEFT JOIN threads th ON th.id = ifnull(c.thread_id, r.thread_id)`,
    space: `ifnull(th.space, iif(json_valid(x.after), json_extract(x.after, '$.fact.space'), NULL))`,
  },
  recall_log: {
    columns: ['x.query', 'x.items'],
    from: 'recall_log x JOIN runs r ON r.id = x.run_id JOIN threads th ON th.id = r.thread_id',
    space: 'th.space',
  },
  facts: {
    columns: [
      ...['x.subject', 'x.predicate', 'x.value', 'x.reason', 'x.search_terms'],
      "x.subject || ' ' || replace(x.predicate, '_', ' ') || ' ' || x.value",
    ],
    from: `facts x LEFT JOIN messages m ON m.id = x.source_msg LEFT JOIN proposals p ON p.id = x.source_msg
           LEFT JOIN threads th ON th.id = ifnull(m.thread_id, json_extract(p.source, '$.threadId'))`,
    space: 'ifnull(x.space, th.space)',
  },
};

export interface Stands {
  /** The conversations in which it stands, each with the first time. */
  threads: Map<string, number>;
  /** The rows of memory, as the purger names them. */
  memory: string[];
  /** What memory was searched for. Such a line goes at once, as nothing else is made of it. */
  searches: string[];
  /** What else the space knows beside its conversations. */
  rows: Found[];
}

/** Every conversation of the space in which one of the words stands, and what memory has of them. */
export async function whereItStands(
  p: { store: Store; blobs: BlobStore },
  space: string,
  reach: Reach,
): Promise<Stands> {
  const out: Stands = { threads: new Map(), memory: [], searches: [], rows: [] };
  const read = (sql: string, ...params: (string | number)[]): Row[] =>
    p.store.readTx((r) => r.prepare(sql).all(params));
  const note = (threadId: string, at: number): void =>
    void out.threads.set(threadId, Math.min(at, out.threads.get(threadId) ?? at));
  const isText = (sha256: string): boolean =>
    read("SELECT 1 AS n FROM blobs WHERE sha256 = ? AND media_type GLOB 'text/*'", sha256).length > 0;
  // Many conversations begin with the same file.
  const known = new Map<Finds, Map<string, Promise<boolean>>>();
  const isIn = (sha256: string, finds: Finds): Promise<boolean> => {
    const its = known.get(finds) ?? new Map<string, Promise<boolean>>();
    known.set(finds, its);
    const says = its.get(sha256) ?? fileSays(p.blobs, sha256, finds, isText);
    its.set(sha256, says);
    return says;
  };
  /** Calls with each row that says one of the words. */
  const search = async (
    of: { columns: readonly string[]; file?: string; at: string; from: string; space: string },
    found: (x: Row, threadId: string | null, at: number) => void,
    says = isSaid,
  ): Promise<void> => {
    const columns = of.columns.map((c, i) => `, ${c} AS c${i}`).join('');
    const sql = `SELECT x.*, x.rowid AS n, th.id AS of_thread, ${of.at} AS of_time${columns} FROM ${of.from}
      WHERE ${of.space} = ? AND x.rowid > ? ORDER BY x.rowid LIMIT ${PAGE}`;
    for (let after = -1; ;) {
      const rows = read(sql, space, after);
      for (const x of rows) {
        const threadId = typeof x['of_thread'] === 'string' ? x['of_thread'] : null;
        const finds = reach.finds(threadId, Number(x['of_time']));
        const texts = of.columns.flatMap((_, i) => (typeof x[`c${i}`] === 'string' ? [x[`c${i}`]] : []));
        const file = of.file === undefined ? null : x[of.file];
        if (
          texts.some((text) => says(String(text), finds)) ||
          (typeof file === 'string' && (await isIn(file, finds)))
        )
          found(x, threadId, Number(x['of_time']));
      }
      if (rows.length < PAGE) return;
      after = Number(rows.at(-1)?.['n']);
      await othersFirst();
    }
  };
  for (const { table, columns, at, thread, join = '' } of TEXTS)
    await search(
      { columns, at, from: `${table} x ${join} JOIN threads th ON th.id = ${thread}`, space: 'th.space' },
      (_, threadId, time) => {
        if (threadId !== null) note(threadId, time);
      },
    );
  // What the owner has typed there and not sent.
  for (const { id } of read('SELECT id FROM threads WHERE space = ?', space)) {
    const threadId = String(id);
    for (const s of p.store.ownerState({ key: `unsent:${threadId}` }))
      if (isSaid(JSON.stringify(s.value), reach.finds(threadId, s.at))) note(threadId, s.at);
  }
  for (const table of Object.keys(MEMORY) as MemoryTable[])
    await search({ ...MEMORY[table], at: 'x.created_at' }, (x) => {
      (table === 'recall_log' ? out.searches : out.memory).push(String(x['id']));
      // A question that memory asks the owner keeps what it asks about.
      const target = String(x['target'] ?? '');
      if (table === 'memory_audit' && target.startsWith('crd_')) out.memory.push(target);
    });

  // An imported message is one text even when it looks like JSON. Keep the name beside the value as rewrite does.
  const literal = (text: string, finds: Finds): boolean => finds(text).length > 0;
  for (const table of Object.keys(OF_SPACE) as Found['table'][]) {
    const { columns, ...of }: OfSpace = OF_SPACE[table];
    await search(
      { ...of, columns: columns.map((c) => `x.${c}`) },
      (x) => out.rows.push({ table, n: Number(x['n']) }),
      table === 'imported_chats' ? literal : isSaid,
    );
  }

  const files = read(FILES, space);
  const look = async (x: Row): Promise<void> => {
    const [threadId, at] = [String(x['thread']), Number(x['at'])];
    if ((out.threads.get(threadId) ?? Infinity) <= at) return;
    if (await fileSays(p.blobs, String(x['blob']), reach.finds(threadId, at), isText)) note(threadId, at);
  };
  for (let i = 0; i < files.length; i += AT_ONCE) await Promise.all(files.slice(i, i + AT_ONCE).map(look));
  return out;
}

/** Whether a kept file has one of the words, or a longer text that it names. */
async function fileSays(
  blobs: BlobStore,
  sha256: string,
  finds: Finds,
  isText: (sha256: string) => boolean,
): Promise<boolean> {
  const text = await textOf(blobs, sha256);
  if (text === null) return false;
  if (isSaid(text, finds)) return true;
  for (const other of wholesIn(text).filter(isText)) {
    const whole = await textOf(blobs, other);
    if (whole !== null && finds(whole).length > 0) return true;
  }
  return false;
}
function wholesIn(text: string): string[] {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? heldBy(value) : [];
  } catch {
    return [];
  }
}
/** Null: the file is gone. */
export async function textOf(blobs: BlobStore, sha256: string): Promise<string | null> {
  try {
    return new TextDecoder().decode(await readBlob(blobs, sha256));
  } catch (e) {
    if (e instanceof XinuError && e.code === 'not_found') return null;
    throw e;
  }
}

const STAND_IN = /\[(?:vault|removed): [^\][\n]{0,400}\]/g;
/** What was said in a space, a page at a time: messages, questions with their answers, and visible imported ones. */
const SAID = [
  `SELECT m.rowid AS n, m.blocks AS said FROM messages m JOIN threads th ON th.id = m.thread_id
   WHERE th.space = ?1 AND m.rowid > ?2 ORDER BY m.rowid LIMIT ${PAGE}`,
  `SELECT c.rowid AS n, json_array(json_object('text', json_extract(c.body, '$.prompt')),
     json_object('text', json_extract(c.body, '$.answer'))) AS said
   FROM cards c JOIN threads th ON th.id = c.thread_id
   WHERE th.space = ?1 AND c.kind = 'question' AND c.rowid > ?2 ORDER BY c.rowid LIMIT ${PAGE}`,
  `SELECT x.rowid AS n, json_array(json_object('text', x.text)) AS said FROM imported_chats x
   WHERE x.space = ?1 AND x.rowid > ?2 AND ${SEEN} ORDER BY x.rowid LIMIT ${PAGE}`,
];
/** Counts on every page, and gives the numbers of the words on it. */
function* counted(page: (sql: string, after: number) => Row[], reach: Reach): Generator<number> {
  const finds = reach.plain;
  if (finds === null) return;
  const count = (text: string): number => finds(text.replace(STAND_IN, (m) => '.'.repeat(m.length))).length;
  for (const sql of SAID)
    for (let after = -1; ;) {
      const rows = page(sql, after);
      let n = 0;
      for (const x of rows)
        for (const { text } of JSON.parse(String(x['said'])) as { text?: string | null }[])
          if (typeof text === 'string') n += count(text);
      yield n;
      if (rows.length < PAGE) break;
      after = Number(rows.at(-1)?.['n']);
    }
}
/**
 * How often words that can be ordinary ones stand in what was said in the space, where nothing says that they are the
 * secret. They are left, and the owner is told so. It is asked after the withdrawal, which has taken out the others.
 */
export function leftIn(r: Reader, space: string, reach: Reach): number {
  let all = 0;
  for (const n of counted((sql, after) => r.prepare(sql).all([space, after]), reach)) all += n;
  return all;
}
/** The same outside of a transaction, with a pause behind each page. */
export async function leftOf(store: Store, space: string, reach: Reach): Promise<number> {
  let all = 0;
  const page = (sql: string, after: number): Row[] => store.readTx((r) => r.prepare(sql).all([space, after]));
  for (const n of counted(page, reach)) {
    all += n;
    await othersFirst();
  }
  return all;
}
