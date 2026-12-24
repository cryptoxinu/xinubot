import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { EventRow, SqlDriver, Store } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const idIn = (o: Json | undefined, name: string): string | null => {
  const v = isObject(o) ? o[name] : undefined;
  return typeof v === 'string' ? v : null;
};

const THREAD_OF = {
  runId: 'SELECT thread_id AS id FROM runs WHERE id = ?',
  actionId: 'SELECT r.thread_id AS id FROM actions a JOIN runs r ON r.id = a.run_id WHERE a.id = ?',
  cardId: 'SELECT thread_id AS id FROM cards WHERE id = ?',
  draftId: 'SELECT thread_id AS id FROM drafts WHERE id = ?',
  messageId: 'SELECT thread_id AS id FROM messages WHERE id = ?',
  proposalId: "SELECT json_extract(source, '$.threadId') AS id FROM proposals WHERE id = ?",
} as const;
type Ref = keyof typeof THREAD_OF;
const REFS = Object.keys(THREAD_OF) as Ref[];
/** Under these names a payload carries a whole row, which names its thread or its run itself. */
const ROWS = ['thread', 'message', 'card', 'task', 'proposal', 'lease'] as const;

/**
 * The one place that decides what a device may see of a thread that is private to another one (rule 34). Built for one
 * read or one commit: which threads are private never changes after they were made. It asks about each thread when it
 * is named and holds no list of them.
 */
export class Visibility {
  readonly #r: Reader;
  readonly #deviceId: string;
  #all: boolean | null = null;

  constructor(r: Reader, deviceId: string) {
    this.#r = r;
    this.#deviceId = deviceId;
  }

  /** True when nothing is private to another device, which is nearly always. */
  get all(): boolean {
    this.#all ??=
      this.#r
        .prepare('SELECT 1 FROM threads WHERE private_to IS NOT NULL AND private_to <> ? LIMIT 1')
        .get([this.#deviceId]) === undefined;
    return this.#all;
  }

  thread(id: string): boolean {
    if (this.all) return true;
    const row = this.#r
      .prepare('SELECT 1 FROM threads WHERE id = ? AND private_to IS NOT NULL AND private_to <> ?')
      .get([id, this.#deviceId]);
    return row === undefined;
  }

  threadOf(ref: Ref, id: string): string | null {
    const row = this.#r.prepare(THREAD_OF[ref]).get([id]);
    return typeof row?.['id'] === 'string' ? row['id'] : null;
  }

  /** Whether a run, action, card, draft or message may be named by this device. */
  shows(ref: Ref, id: string): boolean {
    if (this.all) return true;
    const thread = this.threadOf(ref, id);
    return thread === null || this.thread(thread);
  }

  /** Whether a JSON object, an event's payload or the body of an audit row, is about a thread that is shown. */
  object(o: Json): boolean {
    if (this.all || !isObject(o)) return true;
    const thread = idIn(o, 'threadId');
    if (thread !== null && !this.thread(thread)) return false;
    if (REFS.some((ref) => idIn(o, ref) !== null && !this.shows(ref, idIn(o, ref) ?? ''))) return false;
    return ROWS.every((name) => {
      const row = o[name];
      if (row === undefined) return true;
      if (name === 'thread' && !this.thread(idIn(row, 'id') ?? '')) return false;
      return this.object(row);
    });
  }

  event(e: EventRow): boolean {
    return this.all || ((e.threadId === undefined || this.thread(e.threadId)) && this.object(e.payload));
  }

  /** A file is hidden when a hidden thread uses it and no thread that is shown does. */
  blob(sha: string): boolean {
    if (this.all) return true;
    const users = this.#r
      .prepare(
        `SELECT thread_id AS id FROM messages, json_each(messages.blocks) b WHERE json_extract(b.value, '$.blob') = ?1
         UNION SELECT thread_id FROM cards WHERE instr(body, ?1) > 0
         UNION SELECT thread_id FROM drafts WHERE text_blob = ?1
         UNION SELECT r.thread_id FROM steps s JOIN runs r ON r.id = s.run_id WHERE s.result_blob = ?1
         UNION SELECT r.thread_id FROM actions a JOIN runs r ON r.id = a.run_id WHERE a.payload_blob = ?1
         UNION SELECT thread_id FROM sessions WHERE prefix_blob = ?1 OR observation_blob = ?1`,
      )
      .all([sha])
      .map((row) => String(row['id']));
    return users.length === 0 || users.some((id) => this.thread(id));
  }

  /** The keys of owner state that name a thread: `read:` and `unsent:`. */
  stateKey(key: string): boolean {
    const [, thread] = key.split(':');
    return thread === undefined || this.thread(thread);
  }
}

export const hidden = (what: string): never => {
  throw new XinuError('not_found', `no such ${what}`);
};

/** An event as this device gets it: whole, or `withheld` under the same `seq`. */
export function frameFor(e: EventRow, v: Visibility, store: Store, deviceId: string): Json {
  if (!v.event(e)) return { seq: e.seq, type: 'withheld', payload: {}, at: e.at };
  // The stored counts are those of all threads. The present ones of this device stand in for them.
  if (e.type === 'inbox.changed' && !v.all) return { ...e, payload: { ...store.inbox(deviceId) } };
  return { ...e };
}
