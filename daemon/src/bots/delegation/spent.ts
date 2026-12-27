import type { TaskRecord, TaskSpent } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { QUIET, type Scope, costBy } from '../../engine/usage.ts';
import { type Task, isHandedOn, recordOfTask } from './tasks.ts';

/** Each run that was woken for a task is a root of its own. What it hands on is another task, with another root. */
const ROOTS = "SELECT id FROM runs WHERE thread_id = ? AND link = 'handoff'";
const workIn = (threadId: string): Scope => ({
  where: `u.step_id NOT GLOB '${QUIET}*' AND r.root_id IN (${ROOTS})`,
  params: [threadId],
});

/**
 * What the ledger has of a task: all its tries, with what they began below them. Null when it has nothing, as for a task
 * that a bot keeps for itself: the run that does it does other things too.
 */
export function spentOn(r: Reader, k: Task): TaskSpent | null {
  if (!isHandedOn(k) || k.threadId === undefined) return null;
  const settled = costBy(r, 'r.root_id', workIn(k.threadId));
  // The details of old usage go into the totals of the months. Each run keeps its own sum.
  const sums = r
    .prepare(`SELECT ifnull(sum(spent_micro), 0) AS cost FROM runs WHERE root_id IN (${ROOTS})`)
    .get([k.threadId]);
  const costMicro = Number(sums?.['cost']);
  if (settled.length === 0 && costMicro === 0) return null;
  const isWhole = costMicro === settled.reduce((n, x) => n + Number(x['cost']), 0);
  const estimated = !isWhole || settled.some((x) => x['estimated'] === 1);
  return { costMicro, ...(estimated ? { estimated } : {}) };
}

export function withSpent(r: Reader, k: Task): TaskRecord {
  const spent = spentOn(r, k);
  return { ...recordOfTask(k), ...(spent === null ? {} : { spent }) };
}
