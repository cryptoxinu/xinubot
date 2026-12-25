import type { Reader } from './rows.ts';

/**
 * Whether a device that the owner has not called theirs, or has said is not, had a word in what this run was given until
 * then: by a message or by its answer on a card, in its talk or in one above it, or in any run of the same work, whose
 * results come back to it (R-541). What a bot answered to such words still stands there. Only a reset starts empty: the
 * other sessions open with what the one before them left.
 *
 * What goes from a talk into others, asks here: what is written down for later, what memory keeps, and what the bot
 * looks up in earlier chats.
 */
export function inQuestion(r: Reader, runId: string, until = Number.MAX_SAFE_INTEGER): boolean {
  // For nearly everybody there is no such device, and nothing is looked through.
  if (r.prepare('SELECT 1 AS n FROM devices WHERE is_owners = 0 LIMIT 1').get() === undefined) return false;
  return (
    r
      .prepare(
        `WITH RECURSIVE up (id, parent_id, thread_id) AS (
             SELECT id, parent_id, thread_id FROM runs WHERE id = ?1
             UNION SELECT p.id, p.parent_id, p.thread_id FROM up JOIN runs p ON p.id = up.parent_id),
           -- The first session of a chat begins after the words that began the chat, so its time says nothing.
           talks (thread_id, since) AS MATERIALIZED (
             SELECT u.thread_id, ifnull((SELECT max(s.started_at) FROM sessions s
               WHERE s.thread_id = u.thread_id AND s.reason = 'reset' AND s.started_at <= ?2), 0)
             FROM (SELECT DISTINCT thread_id FROM up) u),
           work (id) AS MATERIALIZED (
             SELECT id FROM up UNION SELECT r.id FROM talks t
               JOIN runs own ON own.thread_id = t.thread_id AND own.created_at >= t.since AND own.created_at <= ?2
               JOIN runs r ON r.root_id = own.root_id)
         SELECT 1 AS n FROM talks t JOIN messages m ON m.thread_id = t.thread_id AND m.created_at >= t.since
             JOIN devices d ON d.id = m.device_id
           WHERE m.role = 'owner' AND m.created_at <= ?2 AND d.is_owners = 0
         UNION ALL SELECT 1 FROM work w JOIN messages m ON m.run_id = w.id JOIN devices d ON d.id = m.device_id
           WHERE m.role = 'owner' AND m.created_at <= ?2 AND d.is_owners = 0
         UNION ALL SELECT 1 FROM talks t JOIN cards c ON c.thread_id = t.thread_id AND c.resolved_at >= t.since
             JOIN devices d ON d.id = c.resolved_by
           WHERE c.kind IN ('question', 'draft') AND c.resolved_at <= ?2 AND d.is_owners = 0
         UNION ALL SELECT 1 FROM work w JOIN cards c ON c.run_id = w.id JOIN devices d ON d.id = c.resolved_by
           WHERE c.kind IN ('question', 'draft') AND c.resolved_at <= ?2 AND d.is_owners = 0
         LIMIT 1`,
      )
      .get([runId, until]) !== undefined
  );
}
