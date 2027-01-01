import type { MessageBlock } from '@xinu/proto';
import { findChange } from '../../bots/home-log.ts';
import type { Reader } from '../../engine/rows.ts';
import { didTaskSince } from '../../scheduler/occurrences.ts';
import type { Home } from '../schema/types.ts';
import { type Replaced, replacedIn } from '../../vault/replaced.ts';
import { STANDING } from './rules.ts';

export type Receipt = Extract<MessageBlock, { type: 'receipt' }>;
/** What was taught or changed last in a thread, and the task that is talked of. */
export interface Last {
  /** The last receipt that has something to take back. */
  receipt: (Receipt & { version: string }) | null;
  /** Nothing was answered since, so "undo that" can mean nothing else. */
  isFresh: boolean;
  home: Home | null;
  task: string | null;
  /** The last thing that was said to have changed is a value of the vault: "undo that" is of it, and of no task. */
  replaced: Replaced | null;
  /** All that the last answer changed, the newest first: one message can change a password and a task (TK-29). */
  together: LastChange[];
}
export type LastChange = { receipt: Receipt & { version: string } } | { replaced: Replaced };
/** After so many messages of the owner "that" means something else. */
const NEAR = 6;

/** What "it", "that" and "undo that" can mean in this thread. */
export function lastOf(r: Reader, threadId: string, bot: string): Last {
  const since = Number(
    r
      .prepare(
        // What came before all that they have written here is near too: they can have shown a task and written nothing yet.
        `SELECT iif(count(*) < ${NEAR}, 0, min(n)) AS n FROM (SELECT n FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC LIMIT ${NEAR})`,
      )
      .get([threadId])?.['n'] ?? 0,
  );
  const told = r
    .prepare(
      `SELECT m.id, m.n, m.run_id, b.value AS block FROM messages m, json_each(m.blocks) b
       WHERE m.thread_id = ? AND m.role = 'bot' AND m.n >= ? AND b.value ->> 'type' = 'receipt'
         AND (b.value ->> 'version' IS NOT NULL OR b.value ->> 'change' = 'replaced')
         -- It says who keeps a rule, and changed nothing.
         AND b.value ->> 'change' <> 'kept_own' ORDER BY m.n DESC, b.key DESC LIMIT ${NEAR}`,
    )
    .all([threadId, since])
    .map((row) => ({ row, receipt: JSON.parse(String(row['block'])) as Receipt }))
    // A value that was put back already is no longer there to be taken back.
    .map((x) => ({ ...x, value: replacedIn(r, x.receipt) }))
    .filter((x) => x.value !== null || x.receipt.change !== 'replaced');
  // One answer is all that was said between two messages of the owner.
  const from = r
    .prepare("SELECT max(n) AS n FROM messages WHERE thread_id = ? AND role = 'owner' AND n < ?")
    .get([threadId, Number(told[0]?.row['n'] ?? 0)])?.['n'];
  const together = told
    .filter((x) => Number(x.row['n']) > Number(from ?? 0))
    .map((x): LastChange =>
      x.value === null ? { receipt: x.receipt as Receipt & { version: string } } : { replaced: x.value },
    );
  const replaced = told[0]?.value ?? null;
  const newest = replaced === null ? told[0] : undefined;
  const ran = r
    .prepare(
      `SELECT t.task, (SELECT max(n) FROM messages m WHERE m.run_id = t.run_id) AS n
       FROM task_runs t JOIN runs x ON x.id = t.run_id WHERE x.thread_id = ? AND t.bot = ? ORDER BY t.rowid DESC LIMIT 1`,
    )
    .get([threadId, bot]);
  const ranTask = ran !== undefined && Number(ran['n'] ?? 0) >= since ? String(ran['task']) : null;
  /** Whether another run has answered since, or asked. */
  const isFresh = (said: (typeof told)[number]['row']): boolean =>
    r
      .prepare(
        `SELECT 1 AS n FROM messages WHERE thread_id = ?1 AND role = 'bot' AND n > ?2 AND run_id IS NOT ?3
           AND NOT (?3 IS NULL AND n < (SELECT ifnull(min(n), 9e15) FROM messages
             WHERE thread_id = ?1 AND role = 'owner' AND n > ?2))
         UNION ALL SELECT 1 FROM events WHERE thread_id = ?1 AND type = 'card.created'
           AND payload ->> '$.card.runId' IS NOT ?3 AND seq > ifnull((SELECT seq FROM events
             WHERE thread_id = ?1 AND type = 'message.created' AND payload ->> '$.message.id' = ?4), 0) LIMIT 1`,
      )
      // A card answers as well: "This talk uses second from now on" is what "take it back" speaks of then.
      .get([threadId, Number(said['n']), said['run_id'] ?? null, String(said['id'])]) === undefined;
  if (newest === undefined)
    return {
      ...{ receipt: null, isFresh: told[0] !== undefined && isFresh(told[0].row) },
      ...{ home: ranTask === null ? null : 'task', task: ranTask, replaced, together },
    };
  const said = newest.row;
  const receipt = newest.receipt as Receipt & { version: string };
  const paths = findChange(r, receipt.version)?.paths ?? [];
  const home: Home =
    receipt.task !== undefined ? 'task' : paths.includes(STANDING) ? 'all_bots_rule' : 'bot_rule';
  const later = ranTask !== null && Number(ran?.['n']) > Number(said['n']);
  return {
    receipt,
    isFresh: isFresh(said),
    home,
    task: later ? ranTask : (receipt.task ?? ranTask),
    ...{ replaced: null, together },
  };
}

/** The run that has answered what the owner said right before this message. */
function runBefore(r: Reader, threadId: string, messageId: string): string | null {
  const prior = r
    .prepare(
      `SELECT run_id FROM messages WHERE thread_id=?1 AND role='owner'
      AND n < (SELECT n FROM messages WHERE thread_id=?1 AND id=?2) ORDER BY n DESC LIMIT 1`,
    )
    .get([threadId, messageId])?.['run_id'];
  return typeof prior === 'string' ? prior : null;
}

/** Sharing gives other bots a capability. Only the immediately preceding exchange can supply "this". */
export function justDiscussed(r: Reader, threadId: string, bot: string, messageId: string): string | null {
  const prior = runBefore(r, threadId, messageId);
  if (prior === null) return null;
  const tasks = r
    .prepare(
      `SELECT task FROM task_runs WHERE run_id=?1 AND bot=?2
     UNION SELECT b.value ->> 'task' AS task FROM messages m, json_each(m.blocks) b
     WHERE m.run_id=?1 AND m.role='bot' AND b.value ->> 'type'='receipt'`,
    )
    .all([prior, bot]);
  const task = tasks[0]?.['task'];
  return tasks.length === 1 && typeof task === 'string' ? task : null;
}

/**
 * The one task that the answer right before this message has learnt or changed: "Fares on Farefinch too." goes on with it.
 * Whatever the bot has said since, and a run of the task anywhere, can be what the same words are of. Then there is none.
 */
export function justTaught(r: Reader, threadId: string, messageId: string): string | null {
  const answer = r
    .prepare(
      `SELECT id, run_id, created_at FROM messages WHERE thread_id = ?1 AND role = 'bot'
         AND n < (SELECT n FROM messages WHERE thread_id = ?1 AND id = ?2) ORDER BY n DESC LIMIT 1`,
    )
    .get([threadId, messageId]);
  const runId = runBefore(r, threadId, messageId);
  if (answer === undefined || runId === null || answer['run_id'] !== runId) return null;
  const tasks = r
    .prepare(
      `SELECT DISTINCT b.value ->> 'task' AS task FROM messages m, json_each(m.blocks) b
       WHERE m.id = ? AND b.value ->> 'type' = 'receipt' AND b.value ->> 'change' IN ('learnt', 'changed')`,
    )
    .all([String(answer['id'])]);
  const task = tasks[0]?.['task'];
  if (tasks.length !== 1 || typeof task !== 'string') return null;
  if (hasAskedSince(r, threadId, String(answer['id']))) return null;
  const at = Number(answer['created_at']);
  return hasRunSince(r, { task, runId, at }) || didTaskSince(r, task, at) ? null : task;
}
/** A card answers as well, and has no message of its own. */
const hasAskedSince = (r: Reader, threadId: string, messageId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM events WHERE thread_id = ?1 AND type = 'card.created' AND payload ->> '$.card.kind' <> 'notice'
         AND seq > ifnull((SELECT seq FROM events
           WHERE thread_id = ?1 AND type = 'message.created' AND payload ->> '$.message.id' = ?2), 0) LIMIT 1`,
    )
    .get([threadId, messageId]) !== undefined;
/** In any chat and by any bot. One that began before and was still at work by then counts too. */
const hasRunSince = (r: Reader, o: { task: string; runId: string; at: number }): boolean =>
  r
    .prepare(
      `SELECT 1 FROM task_runs t LEFT JOIN runs x ON x.id = t.run_id
       WHERE t.run_id = ?1 OR (t.task = ?2 AND (t.created_at >= ?3 OR t.ended_at >= ?3
         OR (t.ended_at IS NULL AND x.state IN ('queued', 'running', 'needs_owner')))) LIMIT 1`,
    )
    .get([o.runId, o.task, o.at]) !== undefined;
