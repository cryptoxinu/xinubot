import type { Tx } from '../store/index.ts';

const MAX_STEPS = 50;
const MAX_IDENTICAL = 3;
const MAX_FAILURES = 5;
export type StepLimit = 'step_limit' | 'repeated_call' | 'failure_limit';

/** Which limit the steps so far have reached, if any. It counts rows, so a restart does not start it afresh. */
export function stepLimit(t: Pick<Tx, 'prepare'>, runId: string): StepLimit | null {
  const steps = t.prepare('SELECT count(*) AS n FROM steps WHERE run_id = ?').get([runId]);
  if (Number(steps?.['n']) >= MAX_STEPS) return 'step_limit';
  const last = (what: string, n: number): Record<string, unknown>[] =>
    t
      .prepare(
        `SELECT tool, operation, args_digest, status FROM steps WHERE run_id = ? ${what} ORDER BY n DESC LIMIT ${n}`,
      )
      .all([runId]);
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
