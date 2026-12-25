import type { Reader } from './rows.ts';

/** A word of a device that is not the owner's: a message, or its answer on a card. */
interface Word {
  thread: string;
  run: string | null;
  root: string | null;
  at: number;
  /** When the owner said that the device was never theirs. Null while they are still asked. */
  out: number | null;
}
interface Known {
  words: Word[];
  /** By talk the works of those words that have a run there, with the time at which that began. */
  works: Map<string, { root: string; begun: number }[]>;
}

const WORDS = `WITH strange (id, out) AS MATERIALIZED (SELECT id, disowned_at FROM devices WHERE is_owners = 0),
  said (thread, run, at, out) AS (
    SELECT m.thread_id, m.run_id, m.created_at, d.out FROM strange d CROSS JOIN messages m ON m.device_id = d.id
      WHERE m.role = 'owner'
    UNION ALL SELECT c.thread_id, c.run_id, c.resolved_at, d.out FROM strange d
      CROSS JOIN cards c ON c.resolved_by = d.id WHERE c.kind IN ('question', 'draft'))
  SELECT w.*, r.root_id AS root FROM said w LEFT JOIN runs r ON r.id = w.run`;

/**
 * Where a device had a word that the owner has not called theirs, or has said is not (R-541). A word reaches its talk and
 * each talk that has a part in the same work, whose results come back to it, up to a reset. What a bot answered to such
 * words still stands there.
 *
 * With "This was not me" that ends: a run that begins after it is given the talk without those words, and without what was
 * answered after them (`entriesFromRows`). A run that had begun before keeps what it was given.
 *
 * It reads those words once, so one of these answers for a whole search. It lives as long as the transaction that it
 * reads in.
 */
export class Strangers {
  readonly #r: Reader;
  #known: Known | null = null;

  constructor(r: Reader) {
    this.#r = r;
  }

  #all(): Known {
    if (this.#known !== null) return this.#known;
    const r = this.#r;
    // For nearly everybody there is no such device, and nothing is looked through.
    const none = r.prepare('SELECT 1 AS n FROM devices WHERE is_owners = 0 LIMIT 1').get() === undefined;
    const words = (none ? [] : r.prepare(WORDS).all()).map((w): Word => ({
      ...{ thread: String(w['thread']), at: Number(w['at']) },
      run: typeof w['run'] === 'string' ? w['run'] : null,
      root: typeof w['root'] === 'string' ? w['root'] : null,
      out: typeof w['out'] === 'number' ? w['out'] : null,
    }));
    const works: Known['works'] = new Map();
    const roots = [...new Set(words.flatMap((w) => w.root ?? []))];
    if (roots.length > 0)
      for (const row of r
        .prepare(
          'SELECT thread_id, root_id, created_at FROM runs WHERE root_id IN (SELECT value FROM json_each(?))',
        )
        .all([JSON.stringify(roots)])) {
        const thread = String(row['thread_id']);
        const there = works.get(thread) ?? [];
        there.push({ root: String(row['root_id']), begun: Number(row['created_at']) });
        works.set(thread, there);
      }
    return (this.#known = { words, works });
  }

  /** The words that a talk holds at a time, since its last reset before that. */
  #in(thread: string, until: number): Word[] {
    const { words, works } = this.#all();
    if (words.length === 0) return [];
    // The first session of a chat begins after the words that began the chat, so its time says nothing.
    const since = Number(
      this.#r
        .prepare(
          `SELECT ifnull(max(started_at), 0) AS at FROM sessions
           WHERE thread_id = ? AND reason = 'reset' AND started_at <= ?`,
        )
        .get([thread, until])?.['at'] ?? 0,
    );
    const roots = new Set(
      (works.get(thread) ?? []).flatMap((w) => (w.begun >= since && w.begun <= until ? [w.root] : [])),
    );
    return words.filter(
      (w) =>
        w.at <= until && ((w.thread === thread && w.at >= since) || (w.root !== null && roots.has(w.root))),
    );
  }

  /**
   * Whether such a word was in what this run was given until then, in its talk or in one above it. `which`: only those of
   * devices that are out, or all.
   *
   * What goes from a talk into others, asks here: what is written down for later, what memory keeps, and what the bot
   * looks up in earlier chats.
   */
  heardBy(runId: string, until = Number.MAX_SAFE_INTEGER, which: 'all' | 'out' = 'all'): boolean {
    if (this.#all().words.length === 0) return false;
    const up = this.#r
      .prepare(
        `WITH RECURSIVE up (id, parent_id, thread_id, created_at) AS (
           SELECT id, parent_id, thread_id, created_at FROM runs WHERE id = ?
           UNION SELECT p.id, p.parent_id, p.thread_id, p.created_at FROM up JOIN runs p ON p.id = up.parent_id)
         SELECT id, thread_id, created_at FROM up`,
      )
      .all([runId]);
    return up.some((u) =>
      this.#in(String(u['thread_id']), until).some((w) =>
        w.out === null ? which === 'all' : Number(u['created_at']) <= w.out,
      ),
    );
  }

  /** When the last of those went out whose words are in this talk; null when there are none. */
  lastOut(threadId: string): number | null {
    const out = this.#in(threadId, Number.MAX_SAFE_INTEGER).flatMap((w) => w.out ?? []);
    return out.length === 0 ? null : Math.max(...out);
  }
}

/** One question alone. Whoever has several asks one `Strangers`. */
export const inQuestion = (r: Reader, runId: string, until?: number): boolean =>
  new Strangers(r).heardBy(runId, until);
