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

/** The task runs whose rules hold for a run: its own, those of the runs above it, else what the chat did right before. */
export function rowsAtWork(r: Reader, runId: string, now: number): { row: TaskRun; isLater: boolean }[] {
  const family = familyOf(r, runId);
  const own = family.flatMap((run) => taskRunsOf(r, run.id));
  if (own.length > 0) return own.map((row) => ({ row, isLater: false }));
  const top = family.at(-1);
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
