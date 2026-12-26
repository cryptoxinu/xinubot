import type { SqlDriver } from './driver.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** Where a talk goes on from another one: what was said there up to and with this message. */
export interface Fork {
  threadId: string;
  messageId: string;
  /** The event of the message, and its time. */
  seq: number;
  at: number;
}

/** Null for a talk that began by itself. */
export function forkOf(r: Reader, threadId: string): Fork | null {
  const row = r
    .prepare(
      `SELECT t.forked_from, t.forked_message, t.forked_seq, e.at FROM threads t JOIN events e ON e.seq = t.forked_seq
       WHERE t.id = ? AND t.forked_from IS NOT NULL`,
    )
    .get([threadId]);
  if (row === undefined) return null;
  return {
    ...{ threadId: String(row['forked_from']), messageId: String(row['forked_message']) },
    ...{ seq: Number(row['forked_seq']), at: Number(row['at']) },
  };
}

/**
 * For the head of a query: the talk ?1 with those that it goes on from, each with the place (`n`) of the last message of
 * it that belongs here.
 */
export const TALK = `WITH RECURSIVE talk (thread, last) AS (
    SELECT ?1, ${Number.MAX_SAFE_INTEGER}
    UNION ALL SELECT t.forked_from, ifnull((SELECT n FROM messages WHERE id = t.forked_message), 0)
      FROM talk JOIN threads t ON t.id = talk.thread WHERE t.forked_from IS NOT NULL)`;

/** These talks with all that go on from them, and from those again. */
export const withForks = (r: Reader, threads: readonly string[]): string[] =>
  r
    .prepare(
      `WITH RECURSIVE line (id) AS (SELECT value FROM json_each(?)
         UNION SELECT t.id FROM line JOIN threads t ON t.forked_from = line.id)
       SELECT id FROM line`,
    )
    .all([JSON.stringify(threads)])
    .map((x) => String(x['id']));
