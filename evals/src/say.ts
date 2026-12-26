import type { TestContext } from 'node:test';
import type { TaskResult } from './tasks/score.ts';

const MARK = 'metric';

/** States a number that this test measured. The runner of the evals collects it; every other run only shows it. */
export function sayMetric(
  t: Pick<TestContext, 'diagnostic'>,
  id: string,
  value: number | 'unknown',
  samples = 1,
): void {
  t.diagnostic(`${MARK} ${id} ${value} ${samples}`);
}

export interface Said {
  id: string;
  /** Null: the provider stated no number. */
  value: number | null;
  samples: number;
  /** The test file that stated it, as the runner of the tests names it. */
  file?: string;
}

const TASK = 'task';
/** Tells what came of a task of the suite. It holds ids, counts and names of checks alone. */
export function sayTask(t: Pick<TestContext, 'diagnostic'>, result: TaskResult): void {
  t.diagnostic(`${TASK} ${JSON.stringify(result)}`);
}
/** What `sayTask` wrote; null for any other line. */
export function taskIn(line: string): TaskResult | null {
  return line.startsWith(`${TASK} {`) ? (JSON.parse(line.slice(TASK.length + 1)) as TaskResult) : null;
}

/** What `sayMetric` wrote; null for any other line. */
export function saidIn(line: string): Said | null {
  const [mark, id = '', value = '', samples = '', ...more] = line.split(' ');
  if (mark !== MARK || !/^[a-z_]+(\.[a-z0-9_]+)+$/.test(id) || more.length > 0) return null;
  const n = Number(value);
  if (value === '' || (value !== 'unknown' && !Number.isFinite(n))) return null;
  return { id, value: value === 'unknown' ? null : n, samples: Number(samples) || 1 };
}
