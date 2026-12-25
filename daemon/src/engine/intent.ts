import type { Tx } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import { readRun } from './rows.ts';

/**
 * What a run was asked to do, as the id that every send for it carries (R-102): the occurrence of its automation, or
 * the newest message of the owner that its root has read, or a run that took the order of that one up again.
 */
export function intentIn(r: Pick<Tx, 'prepare'>, runId: string): string {
  const run = readRun(r, runId);
  const root = readRun(r, run.rootId);
  if (root.occurrenceId !== undefined) return `occ:${root.occurrenceId}`;
  const row = r
    .prepare("SELECT max(id) AS id FROM messages WHERE thread_id = ? AND run_id IN (?, ?) AND role = 'owner'")
    .get([root.threadId, root.id, run.id]);
  if (typeof row?.['id'] !== 'string')
    throw new XinuError('conflict', 'the run has read no message that says what is wanted');
  return `msg:${row['id']}`;
}
