import type { Tx } from '../store/index.ts';
import type { Run, StepLimit } from './types.ts';

const MAX_IDENTICAL = 3;
const MAX_FAILURES = 5;
/** Of a plan that names no other. */
export const STEPS = 50;
/** The steps of a run that works in no legs are all of the first. */
export const legOf = (run: Run): number => run.leg ?? 1;

/** Which limit the steps of this leg have reached, if any. It counts rows, so a restart does not start it afresh. */
export function stepLimit(t: Pick<Tx, 'prepare'>, run: Run): StepLimit | null {
  const of = [run.id, legOf(run)];
  const steps = t.prepare('SELECT count(*) AS n FROM steps WHERE run_id = ? AND leg = ?').get(of);
  if (Number(steps?.['n']) >= run.stepLimit) return 'step_limit';
  const last = (what: string, n: number): Record<string, unknown>[] =>
    t
      .prepare(
        `SELECT tool, operation, args_digest, status FROM steps WHERE run_id = ? AND leg = ? ${what} ORDER BY n DESC LIMIT ${n}`,
      )
      .all(of);
  const calls = last("AND kind = 'tool'", MAX_IDENTICAL);
  const [first] = calls;
  const same = (s: Record<string, unknown>): boolean =>
    s['args_digest'] !== null &&
    s['tool'] === first?.['tool'] &&
    s['operation'] === first?.['operation'] &&
    s['args_digest'] === first?.['args_digest'];
  if (calls.length === MAX_IDENTICAL && calls.every(same)) return 'repeated_call';
  const failed = (rows: Record<string, unknown>[]): boolean =>
    rows.length === MAX_FAILURES && rows.every((s) => s['status'] === 'failed');
  if (failed(last('', MAX_FAILURES)) || failed(last("AND kind = 'tool'", MAX_FAILURES)))
    return 'failure_limit';
  return null;
}
