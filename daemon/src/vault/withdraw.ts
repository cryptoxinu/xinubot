import type { Json, JsonObject, Labels, MessageBlock, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { ActionPurge } from '../engine/types.ts';
import { type Swap, placesIn, swapped } from '../redact/withheld.ts';
import type { Redactor } from '../ports.ts';
import { threadUpdated } from '../runtime/session.ts';
import type { BlobStore, CardContent, EventRow, Row, SqlDriver, Store, Tx } from '../store/index.ts';
import { readBlob } from '../tools/stored.ts';

/*
 * A value that stood in plain words for a while goes out of everything that was made of them (R-312, step 5; SEC-101):
 * where it stood, the stand-in of its item stands. It is no purge of whole rows, as the rest of the conversation stays
 * and the bot goes on with it.
 */

type Reader = Pick<SqlDriver, 'prepare'>;
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

interface Blob {
  table: 'steps' | 'sessions';
  column: 'result_blob' | 'observation_blob';
  id: string;
  sha256: string;
}
interface NewBlob extends Blob {
  data: Uint8Array;
  about: { mediaType: string; origin: Origin; labels: Labels };
  /** The whole of a long result, which the blob names. */
  full?: { from: string; to: string; data: Uint8Array; about: NewBlob['about'] };
}
/** What was read and worked out before the transaction, as files are read apart from it. */
export interface Withdrawal {
  threads: string[];
  swaps: Swap[];
  since: number;
  /** Every blob that was looked at. When the transaction finds another, all of it is done again. */
  seen: string;
  blobs: NewBlob[];
  actions: string[];
  /** Earlier states of a step, which nothing names any more and which the daily sweep would take. */
  left: string[];
}

export interface WithdrawParts {
  store: () => Store;
  blobs: () => BlobStore;
  actions: () => ActionPurge;
  redactor: () => Redactor;
}

const TRIES = 5;
const encode = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));
const inThreads = 'IN (SELECT value FROM json_each(?1))';
const again = (): XinuError =>
  new XinuError('conflict', 'The conversation went on at the same moment. Try again.', {
    reason: 'withdraw',
  });

/** The blobs of a conversation since a time: its steps, and what its session began with. */
function blobsIn(r: Reader, threads: readonly string[], since: number): Blob[] {
  const list = JSON.stringify(threads);
  const steps = r
    .prepare(
      `SELECT s.id, s.result_blob AS blob FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE r.thread_id ${inThreads} AND ifnull(s.ended_at, ?2) >= ?2 AND s.result_blob IS NOT NULL ORDER BY s.id`,
    )
    .all([list, since]);
  const sessions = r
    .prepare(
      `SELECT id, observation_blob AS blob FROM sessions
       WHERE thread_id ${inThreads} AND created_at >= ?2 AND observation_blob IS NOT NULL ORDER BY id`,
    )
    .all([list, since]);
  const of =
    (table: Blob['table'], column: Blob['column']) =>
    (x: Row): Blob => ({ table, column, id: String(x['id']), sha256: String(x['blob']) });
  return [...steps.map(of('steps', 'result_blob')), ...sessions.map(of('sessions', 'observation_blob'))];
}
const leftSince = (r: Reader, since: number): string[] =>
  r
    .prepare(
      "SELECT sha256 FROM blobs WHERE refs = 0 AND origin <> 'owner' AND created_at >= ? ORDER BY sha256",
    )
    .all([since])
    .map((x) => String(x['sha256']));
/** The conversation, and those of its helpers: a helper may have been told. */
const familyOf = (r: Reader, threadId: string): string[] => [
  ...new Set([
    threadId,
    ...r
      .prepare(
        `SELECT DISTINCT thread_id FROM runs WHERE root_id IN (SELECT root_id FROM runs WHERE thread_id = ?)
           AND parent_id IS NOT NULL`,
      )
      .all([threadId])
      .map((x) => String(x['thread_id'])),
  ]),
];
const actionsIn = (r: Reader, threads: readonly string[], since: number): Row[] =>
  r
    .prepare(
      `SELECT a.id, a.target, a.facts, a.receipt, a.payload_blob FROM actions a JOIN runs r ON r.id = a.run_id
       WHERE r.thread_id ${inThreads} AND a.created_at >= ?2 AND json_extract(a.target, '$.purged') IS NULL
       ORDER BY a.id`,
    )
    .all([JSON.stringify(threads), since]);

/** Takes words out of a conversation, wherever it is stored. */
export class Withdrawals {
  readonly #p: WithdrawParts;
  /** Conversations with a run that had read the words, and what lets the redactor forget them. */
  #held: { threads: readonly string[]; release: () => void }[] = [];

  constructor(p: WithdrawParts) {
    this.#p = p;
  }

  /**
   * `first` runs in the same transaction, before anything is taken out; null from it: nothing is to be done. `last` gets
   * the numbers of the events that say something else now. From here on until the runs that are at work have ended, the
   * redactor keeps the words out of all that is stored or sent, as a run may have them in its memory.
   */
  async run<T>(
    o: { threadId: string; since: number; swaps: readonly Swap[] },
    first: (t: Tx) => T | null,
    last: (t: Tx, value: T, seqs: number[], threads: readonly string[]) => void,
  ): Promise<T | null> {
    const release = this.#p.redactor().withhold(o.swaps);
    try {
      const done = await this.#run(o, first, last);
      if (done === null) release();
      else {
        this.#held.push({ threads: done.threads, release });
        this.#letGo();
      }
      return done?.value ?? null;
    } catch (e) {
      release();
      throw e;
    }
  }
  /** Called with what was committed. */
  saw(events: readonly EventRow[]): void {
    if (this.#held.length > 0 && events.some((e) => e.type === 'run.state')) this.#letGo();
  }
  #letGo(): void {
    const isAtWork = (threads: readonly string[]): boolean =>
      this.#p
        .store()
        .readTx(
          (r) =>
            r
              .prepare(`SELECT 1 AS n FROM runs WHERE thread_id ${inThreads} AND state = 'running' LIMIT 1`)
              .get([JSON.stringify(threads)]) !== undefined,
        );
    this.#held = this.#held.filter((h) => {
      if (isAtWork(h.threads)) return true;
      h.release();
      return false;
    });
  }

  async #run<T>(
    o: { threadId: string; since: number; swaps: readonly Swap[] },
    first: (t: Tx) => T | null,
    last: (t: Tx, value: T, seqs: number[], threads: readonly string[]) => void,
  ): Promise<{ value: T; threads: string[] } | null> {
    for (let n = 1; ; n++) {
      const w = await this.#prepare(o);
      try {
        return this.#p.store().tx((t) => {
          const value = first(t);
          if (value === null) return null;
          last(t, value, this.#apply(t, w), w.threads);
          return { value, threads: w.threads };
        });
      } catch (e) {
        const isLate = e instanceof XinuError && e.details?.['reason'] === 'withdraw';
        if (!isLate || n === TRIES) throw e;
      }
    }
  }

  async #prepare(o: { threadId: string; since: number; swaps: readonly Swap[] }): Promise<Withdrawal> {
    const { store, blobs } = this.#p;
    const swaps = o.swaps.filter((s) => s.words !== '');
    const [threads, found, actions, left] = store().readTx((r) => {
      const threads = familyOf(r, o.threadId);
      const [own, acts] = [blobsIn(r, threads, o.since), actionsIn(r, threads, o.since)];
      return [threads, own, acts, leftSince(r, o.since)] as const;
    });
    const w: Withdrawal = { threads, swaps, since: o.since, seen: '', blobs: [], actions: [], left: [] };
    w.seen = JSON.stringify([found, actions.map((a) => String(a['id']))]);
    const holds = (text: string): boolean => swaps.some((s) => placesIn(text, s.words).length > 0);
    for (const b of found) {
      const change = await this.#changed(b, swaps);
      if (change !== null) w.blobs.push(change);
    }
    for (const a of actions) {
      const columns = [a['target'], a['facts'], a['receipt'] ?? ''].map(String);
      const payload = new TextDecoder().decode(await readBlob(blobs(), String(a['payload_blob'])));
      if ([...columns, payload].some(holds)) w.actions.push(String(a['id']));
    }
    for (const sha256 of left) if (await this.#holds(sha256, swaps)) w.left.push(sha256);
    return w;
  }

  /** Whether a file has one of the words, as they are or as they stand in JSON. */
  async #holds(sha256: string, swaps: readonly Swap[]): Promise<boolean> {
    try {
      const text = new TextDecoder().decode(await readBlob(this.#p.blobs(), sha256));
      return swaps.some(
        ({ words }) => text.includes(words) || text.includes(JSON.stringify(words).slice(1, -1)),
      );
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return false;
      throw e;
    }
  }

  async #changed(b: Blob, swaps: readonly Swap[]): Promise<NewBlob | null> {
    const { store, blobs } = this.#p;
    const aboutOf = (sha256: string): NewBlob['about'] => {
      const row = store().readTx((r) =>
        r.prepare('SELECT media_type, origin, labels FROM blobs WHERE sha256 = ?').get([sha256]),
      );
      if (row === undefined) throw again();
      const labels = JSON.parse(String(row['labels'])) as Labels;
      return { mediaType: String(row['media_type']), origin: row['origin'] as Origin, labels };
    };
    let bytes: Uint8Array;
    try {
      bytes = await readBlob(blobs(), b.sha256);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Json;
    let next = swapped(value, swaps);
    let full: NewBlob['full'];
    const result = isObject(value) ? value['result'] : undefined;
    const from = isObject(result) ? result['full'] : undefined;
    if (typeof from === 'string') {
      const whole = new TextDecoder().decode(await readBlob(blobs(), from));
      const clean = swapped(whole, swaps);
      if (clean !== whole) {
        const data = new TextEncoder().encode(clean);
        full = { from, to: sha256Hex(data), data, about: aboutOf(from) };
        next = JSON.parse(JSON.stringify(next).replaceAll(from, full.to)) as Json;
      }
    }
    const data = encode(next);
    if (JSON.stringify(next) === JSON.stringify(value)) return null;
    // What a provider keeps of its own thoughts is closed to us, so it goes with the words that it may repeat.
    return { ...b, data: withoutThoughts(next, data), about: aboutOf(b.sha256), ...(full && { full }) };
  }

  /** Gives the numbers of the events that say something else now. */
  #apply(t: Tx, w: Withdrawal): number[] {
    const { blobs, actions } = this.#p;
    const now = JSON.stringify([
      blobsIn(t, w.threads, w.since),
      actionsIn(t, w.threads, w.since).map((a) => String(a['id'])),
    ]);
    if (now !== w.seen) throw again();
    for (const b of w.blobs) {
      if (b.full !== undefined) {
        blobs().putIn(t, b.full.data, b.full.about);
        blobs().addRef(t, b.full.to);
        blobs().dropNow(t, b.full.from);
      }
      const { sha256 } = blobs().putIn(t, b.data, b.about);
      blobs().addRef(t, sha256);
      blobs().dropNow(t, b.sha256);
      t.prepare(`UPDATE ${b.table} SET ${b.column} = ? WHERE id = ?`).run([sha256, b.id]);
    }
    const drop = (sha256: string): void => {
      blobs().addRef(t, sha256);
      blobs().dropNow(t, sha256);
    };
    const unused = new Set(leftSince(t, w.since));
    for (const sha256 of w.left) if (unused.has(sha256)) drop(sha256);
    return this.#rows(t, w, (id, tombstone) => {
      const row = t.prepare('SELECT payload_blob FROM actions WHERE id = ?').get([id]);
      const payload = String(row?.['payload_blob']);
      blobs().addRef(t, payload);
      actions().blank(t, id, tombstone);
      blobs().dropNow(t, payload);
    });
  }

  #rows(t: Tx, w: Withdrawal, blank: (action: string, tombstoneId: string) => void): number[] {
    const list = JSON.stringify(w.threads);
    const seqs = new Set<number>();
    for (const { words } of w.swaps) {
      // As the words stand inside a stored text.
      const holding = JSON.stringify(words).slice(1, -1);
      const rows = (sql: string, ...more: string[]): Row[] => t.prepare(sql).all([list, holding, ...more]);
      for (const n of t.rewriteEvents(holding, (p) => swapped(p, w.swaps, true), w.threads)) seqs.add(n);
      for (const m of rows(
        `SELECT id, blocks FROM messages WHERE thread_id ${inThreads} AND instr(blocks, ?2) > 0`,
      ))
        t.rewriteMessage(
          String(m['id']),
          swapped(JSON.parse(String(m['blocks'])) as MessageBlock[], w.swaps, true),
        );
      for (const c of rows(
        `SELECT id, body, fallback FROM cards
         WHERE thread_id ${inThreads} AND (instr(body, ?2) > 0 OR instr(fallback, ?3) > 0)`,
        words,
      )) {
        const body = swapped(JSON.parse(String(c['body'])) as CardContent['body'], w.swaps, true);
        const { fallback } = c;
        t.updateCard(String(c['id']), {
          body,
          ...(typeof fallback === 'string' ? { fallback: swapped(fallback, w.swaps) } : {}),
        });
      }
      for (const x of t.prepare(`SELECT id, title FROM threads WHERE id ${inThreads}`).all([list])) {
        const title = swapped(String(x['title']), w.swaps);
        if (title === x['title']) continue;
        t.prepare('UPDATE threads SET title = ? WHERE id = ?').run([title, String(x['id'])]);
        threadUpdated(t, String(x['id']));
      }
      t.rewriteUnsent(w.threads, holding, (v) => swapped(v, w.swaps));
      for (const [table, column, isJson, where] of VIEW_TEXTS)
        for (const v of rows(
          `SELECT rowid AS n, ${column} AS text FROM ${table}
           WHERE ${where} AND (instr(${column}, ?2) > 0 OR instr(${column}, ?3) > 0)`,
          words,
        )) {
          const text = String(v['text']);
          const next = isJson
            ? JSON.stringify(swapped(JSON.parse(text) as Json, w.swaps))
            : swapped(text, w.swaps);
          t.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run([next, Number(v['n'])]);
        }
    }
    for (const id of w.actions) blank(id, w.swaps[0]?.item ?? '');
    return [...seqs].sort((a, b) => a - b);
  }
}
/** The screens that a bot composed in the conversation. */
const OF_VIEW = `view_id IN (SELECT id FROM views WHERE thread_id ${inThreads})`;
const VIEW_TEXTS = [
  ['views', 'title', false, `thread_id ${inThreads}`],
  ['views', 'name', false, `thread_id ${inThreads}`],
  ['views', 'body', true, `thread_id ${inThreads}`],
  ['view_revs', 'body', true, OF_VIEW],
  ['view_revs', 'change', false, OF_VIEW],
  ['view_state', 'state', true, OF_VIEW],
] as const;

/** A step without the parts that only its provider can read. */
function withoutThoughts(v: Json, data: Uint8Array): Uint8Array {
  if (!isObject(v) || !isObject(v['output']) || !Array.isArray(v['output']['parts'])) return data;
  const parts = v['output']['parts'].filter(
    (p) => !isObject(p) || !isObject(p['block']) || p['block']['type'] !== 'provider_state',
  );
  return encode({ ...v, output: { ...v['output'], parts } });
}
