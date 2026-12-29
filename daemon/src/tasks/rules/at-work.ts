import { type Reader, atReset, findRun, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { type TaskRun, taskRunsOf } from '../pick/runs.ts';

/** So long after a task the messages of its chat may still be about what it found. */
const LATER_MS = 24 * 60 * 60_000;

/** The runs from this one up to the one that a message began. */
function familyOf(r: Reader, runId: string): Run[] {
  const all = [readRun(r, runId)];
  for (let up = all[0]?.parentId; up !== undefined;) {
    const above = findRun(r, up);
    if (above === null) break;
    all.push(above);
    up = above.parentId;
  }
  return all;
}

/**
 * The talk of a task that another bot has handed on is about that work alone. What the owner says there ("go on") begins a
 * run with nothing above it, and the work is the same: the rules of the one that gave it hold until it is over.
 */
function handedTo(r: Reader, threadId: string, now: number): { by: string; isOver: boolean } | null {
  const row = r
    .prepare(
      `SELECT x.parent_id, x.created_at AS at,
         EXISTS (SELECT 1 FROM tasks k WHERE k.thread_id = ?1 AND k.root_run_id IS NOT NULL
           AND k.state IN ('open', 'claimed')) AS is_open
       FROM runs x WHERE x.thread_id = ?1 AND x.link = 'handoff' AND x.parent_id IS NOT NULL
       ORDER BY x.rowid DESC LIMIT 1`,
    )
    .get([threadId]);
  if (typeof row?.['parent_id'] !== 'string') return null;
  const isOver = row['is_open'] !== 1;
  return isOver && Number(row['at']) <= now - LATER_MS ? null : { by: row['parent_id'], isOver };
}

/** The task runs whose rules hold for a run: its own, those of the runs above it, else what the chat did right before. */
export function rowsAtWork(r: Reader, runId: string, now: number): { row: TaskRun; isLater: boolean }[] {
  const family = familyOf(r, runId);
  const own = family.flatMap((run) => taskRunsOf(r, run.id));
  const top = family.at(-1);
  const handed = top?.source === 'owner' ? handedTo(r, top.threadId, now) : null;
  const given = handed === null ? [] : familyOf(r, handed.by).flatMap((run) => taskRunsOf(r, run.id));
  const held = [...own, ...(handed?.isOver === false ? given : [])];
  if (held.length > 0) return held.map((row) => ({ row, isLater: false }));
  if (given.length > 0) return given.map((row) => ({ row, isLater: true }));
  if (top?.source !== 'owner') return [];
  // A reset starts anew, as for whatever else a chat has heard.
  const last = r
    .prepare(
      `SELECT t.run_id FROM task_runs t JOIN runs x ON x.id = t.run_id
       WHERE x.thread_id = ?1 AND x.id <> ?2 AND t.created_at > ?3
         AND EXISTS (SELECT 1 FROM messages m WHERE m.run_id = x.id AND m.n > ${atReset('?1')})
       ORDER BY t.rowid DESC LIMIT 1`,
    )
    .get([top.threadId, top.id, now - LATER_MS]);
  return last === undefined
    ? []
    : taskRunsOf(r, String(last['run_id'])).map((row) => ({ row, isLater: true }));
}
