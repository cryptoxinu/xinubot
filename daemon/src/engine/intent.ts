import type { Tx } from '../store/index.ts';
import { XinuError } from '../errors.ts';
import { isNews } from './links.ts';
import { readRun } from './rows.ts';
import type { Run } from './types.ts';

/**
 * What a run was asked to do, as the id that every send for it carries (R-102): the occurrence of its automation, or
 * the newest message of the owner that its root has read, or a run that took the order of that one up again. A run that
 * another one began has it from there, so that two bots that work for one request send one answer.
 */
export function intentIn(r: Pick<Tx, 'prepare'>, runId: string): string {
  const found = intentOrNone(r, readRun(r, runId));
  if (found === null) throw new XinuError('conflict', 'the run has read no message that says what is wanted');
  return found;
}
/** As `intentIn`, or null: a run that nobody has asked for anything has nothing to pass on either. */
export function intentOrNone(r: Pick<Tx, 'prepare'>, run: Run): string | null {
  // The owner may write while a run tells them what another one has brought: from then on it works for that.
  return (isNews(run) ? asked(r, run) : null) ?? run.requestRef ?? ofRoot(r, readRun(r, run.rootId), run);
}

const ofRoot = (r: Pick<Tx, 'prepare'>, root: Run, run: Run): string | null =>
  root.occurrenceId === undefined ? asked(r, root, run) : `occ:${root.occurrenceId}`;
/** The newest message of the owner in the thread of `run` that it or `other` has read. */
function asked(r: Pick<Tx, 'prepare'>, run: Run, other = run): string | null {
  const row = r
    .prepare(
      `SELECT id FROM messages WHERE thread_id = ? AND run_id IN (?, ?) AND role = 'owner'
       ORDER BY n DESC LIMIT 1`,
    )
    .get([run.threadId, run.id, other.id]);
  return typeof row?.['id'] === 'string' ? `msg:${row['id']}` : null;
}
