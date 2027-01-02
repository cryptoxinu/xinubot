import { forkOf } from '../store/forks.ts';
import type { Reader } from './rows.ts';

/** A word of a device that is not the owner's: a message, or its answer on a card. */
interface Word {
  thread: string;
  root: string | null;
  at: number;
  /** The owner said that the device was never theirs. Null while they are still asked. */
  out: Out | null;
}
/** The numbers of the last run and of the last session there were at that moment. */
interface Out {
  run: number;
  session: number;
}
interface Known {
  words: Word[];
  /** By talk the works that such a word was said in and that have a run there, with the time at which that began. */
  works: Map<string, { root: string; begun: number }[]>;
}

const WORDS = `WITH strange (id, out_run, out_session) AS MATERIALIZED (
    SELECT id, out_run, out_session FROM devices WHERE is_owners = 0),
  said (thread, run, at, out_run, out_session) AS (
    SELECT m.thread_id, m.run_id, m.created_at, d.out_run, d.out_session FROM strange d CROSS JOIN messages m ON m.device_id = d.id
      WHERE m.role = 'owner'
    UNION ALL SELECT c.thread_id, c.run_id, c.resolved_at, d.out_run, d.out_session FROM strange d
      CROSS JOIN cards c ON c.resolved_by = d.id
      WHERE c.kind IN ('question', 'secret_form', 'redact_review', 'file_handoff', 'draft'))
  SELECT w.*, r.root_id AS root FROM said w LEFT JOIN runs r ON r.id = w.run`;

/**
 * Each run that had a part in one work with one of these. What was handed on to another bot is a work of its own, whose
 * result comes back all the same, so for this they are one.
 */
const WORKS = `WITH RECURSIVE part (root, own) AS (
    SELECT value, value FROM json_each(?)
    UNION SELECT part.root, above.root_id FROM part CROSS JOIN runs h ON h.id = part.own
      CROSS JOIN runs above ON above.id = h.parent_id
    UNION SELECT part.root, h.id FROM part CROSS JOIN runs above ON above.root_id = part.own
      CROSS JOIN runs h ON h.parent_id = above.id WHERE h.root_id = h.id)
  SELECT part.root, r.thread_id, r.created_at FROM part CROSS JOIN runs r ON r.root_id = part.own`;
/**
 * What runs of other talks have begun in this one: with it came what was known there by then. By the index that holds
 * these few alone, else each run of a long talk would be looked at.
 */
const GIVEN = `SELECT c.id, c.created_at, above.thread_id FROM runs c INDEXED BY runs_given
  CROSS JOIN runs above ON above.id = c.parent_id
  WHERE c.thread_id = ?1 AND c.parent_id IS NOT NULL AND c.created_at BETWEEN ?2 AND ?3 AND above.thread_id <> ?1`;

/**
 * Where a device had a word that the owner has not called theirs, or has said is not (R-541). A word reaches its talk,
 * each talk that has a part in the same work, whose results come back to it, and each to which work was given from there
 * afterwards, up to a reset. What a bot answered to such words still stands there.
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
      root: typeof w['root'] === 'string' ? w['root'] : null,
      out: typeof w['out_run'] === 'number' ? { run: w['out_run'], session: Number(w['out_session']) } : null,
    }));
    const works: Known['works'] = new Map();
    const roots = [...new Set(words.flatMap((w) => w.root ?? []))];
    if (roots.length > 0)
      for (const row of r.prepare(WORKS).all([JSON.stringify(roots)])) {
        const thread = String(row['thread_id']);
        const there = works.get(thread) ?? [];
        there.push({ root: String(row['root']), begun: Number(row['created_at']) });
        works.set(thread, there);
      }
    return (this.#known = { words, works });
  }

  /** The words that a talk holds at a time, since its last reset before that. `seen`: the runs that were looked at. */
  #in(thread: string, until: number, seen = new Set<string>()): Word[] {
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
    const said = words.filter(
      (w) =>
        w.at <= until && ((w.thread === thread && w.at >= since) || (w.root !== null && roots.has(w.root))),
    );
    // What was said in the talk that this one goes on from stands here too, up to a reset.
    const fork = since === 0 ? forkOf(this.#r, thread) : null;
    if (fork !== null) said.push(...this.#in(fork.threadId, Math.min(until, fork.at), seen));
    for (const c of this.#r.prepare(GIVEN).all([thread, since, until])) {
      const id = String(c['id']);
      if (seen.has(id)) continue;
      seen.add(id);
      said.push(...this.#in(String(c['thread_id']), Number(c['created_at']), seen));
    }
    return said;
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
        `WITH RECURSIVE up (n, parent_id, thread_id) AS (
           SELECT rowid, parent_id, thread_id FROM runs WHERE id = ?
           UNION SELECT p.rowid, p.parent_id, p.thread_id FROM up JOIN runs p ON p.id = up.parent_id)
         SELECT n, thread_id FROM up`,
      )
      .all([runId]);
    return up.some((u) =>
      this.#in(String(u['thread_id']), until).some((w) =>
        w.out === null ? which === 'all' : Number(u['n']) <= w.out.run,
      ),
    );
  }

  /** When the last of those went out whose words are in this talk; null when there are none. */
  lastOut(threadId: string): Out | null {
    const out = this.#in(threadId, Number.MAX_SAFE_INTEGER).flatMap((w) => w.out ?? []);
    if (out.length === 0) return null;
    return { run: Math.max(...out.map((o) => o.run)), session: Math.max(...out.map((o) => o.session)) };
  }
}

/** One question alone. Whoever has several asks one `Strangers`. */
export const inQuestion = (r: Reader, runId: string, until?: number): boolean =>
  new Strangers(r).heardBy(runId, until);
