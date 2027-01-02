import { type Metric, budgetOf } from './metrics.ts';
import type { Judged } from './tasks/judged.ts';
import { type TaskResult, whyOf } from './tasks/score.ts';

export interface JourneyRow {
  id: string;
  case: string;
  /** A part never counts as a pass of the journey. */
  full: boolean;
  ok: boolean;
  ms: number;
}
export interface Results {
  schema: 1;
  commit: string;
  startedAt: string;
  seed: number;
  /** Of the scripts, prices and worlds. Two results are comparable only when it is the same. */
  fixtures: string;
  /** Everything of its place was asked for, and the run came to its end. */
  whole: boolean;
  /** The cases that failed or were left out, each by the part of its name before the colon. */
  failed: string[];
  skipped: string[];
  metrics: Metric[];
  journeys: JourneyRow[];
  /** Of a live suite that asks each company the same: which ones it asked. */
  asked?: string[];
  /** Of the tasks that ran, each with the trace that finishes the job. */
  tasks?: TaskResult[];
  round?: { id: string; part: 'all' | 'paid' | 'plan' };
  /** Of the live run of the tasks: how the judge of what an answer means read the labelled ones. */
  judge?: Judged;
}

export const FAR = 0.1;
export const FAR_WHEN_IT_SWINGS = 0.3;

export type Change = 'better' | 'worse' | 'same' | 'none';
/** Whether both numbers come from the same test. Another one takes another number of the same code. */
export const sameTest = (a: Metric, b: Metric): boolean => a.by === b.by;
/** Against the baseline: `worse` is more than 10 percent, or 30 for what swings by itself (rule 20). */
export function changeOf(now: Metric, then: Metric | undefined): { change: Change; by: number | null } {
  if (now.value === null || then === undefined || then.value === null || !sameTest(now, then))
    return { change: 'none', by: null };
  if (now.value === then.value) return { change: 'same', by: 0 };
  const by = then.value === 0 ? Infinity : (now.value - then.value) / Math.abs(then.value);
  const good = now.gate?.op === '>=' ? by > 0 : by < 0;
  const limit = budgetOf(now.id)?.swings === true ? FAR_WHEN_IT_SWINGS : FAR;
  if (Math.abs(by) <= limit) return { change: 'same', by };
  return { change: good ? 'better' : 'worse', by };
}

const number = (n: number | null): string =>
  n === null ? '–' : Number.isInteger(n) ? String(n) : n.toFixed(n < 10 ? 3 : 1);
const gateText = (m: Metric): string => (m.gate === null ? 'watched' : `${m.gate.op} ${m.gate.value}`);
const ORDER: Record<Metric['status'], number> = { fail: 0, unknown: 1, not_measured: 2, pass: 3, watch: 4 };

/** What is by more than its noise worse than the baseline, and what cannot be held against it. */
export function againstBaseline(r: Results, baseline: Results): { worse: string[]; other: string[] } {
  const [worse, other]: [string[], string[]] = [[], []];
  for (const now of r.metrics) {
    const then = baseline.metrics.find((m) => m.id === now.id);
    if (then === undefined || then.value === null || now.value === null) continue;
    if (r.fixtures !== baseline.fixtures || !sameTest(now, then)) other.push(now.id);
    else if (changeOf(now, then).change === 'worse')
      worse.push(`${now.id}: ${number(then.value)} -> ${number(now.value)} ${now.unit}`);
  }
  return { worse, other };
}

/** Failures first. It holds ids, numbers and places alone (rule 22). */
export function tableOf(r: Results, previous: Results | null, baseline: Results | null): string {
  const cell = (x: Results | null, m: Metric): string => {
    if (x === null) return 'none';
    const then = x.metrics.find((o) => o.id === m.id);
    if (then === undefined || then.value === null) return '–';
    // The two would differ although the code is the same.
    return x.fixtures === r.fixtures && sameTest(m, then) ? number(then.value) : 'another test';
  };
  const base = baseline?.fixtures === r.fixtures ? baseline : null;
  const rows = [...r.metrics]
    .sort((a, b) => ORDER[a.status] - ORDER[b.status])
    .map((m) => {
      const { change, by } = changeOf(
        m,
        base?.metrics.find((o) => o.id === m.id),
      );
      const moved =
        by === null ? '–' : `${change} ${Number.isFinite(by) ? `${(by * 100).toFixed(0)}%` : 'from 0'}`;
      const cells = [
        ...[m.id, gateText(m), number(m.value), cell(previous, m), cell(baseline, m), moved],
        ...[m.reason === undefined ? m.status : `${m.status}: ${m.reason}`, m.place, m.unit],
      ];
      return `| ${cells.join(' | ')} |`;
    });
  const journeys = r.journeys.map(
    (j) => `| ${j.id} | ${j.case} | ${j.ok ? (j.full ? 'pass' : 'part') : 'FAIL'} | ${j.ms} |`,
  );
  return [
    `Commit ${r.commit}, seed ${r.seed}${r.whole ? '' : ', not the whole run'}`,
    '',
    ...(r.failed.length === 0 ? [] : [`Failed, ${r.failed.length}: ${r.failed.join(', ')}`, '']),
    ...(r.skipped.length === 0 ? [] : [`Left out, ${r.skipped.length}: ${r.skipped.join(', ')}`, '']),
    '| Budget | Gate | This run | Previous | Baseline | Change | Status | Place | Unit |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    '| Journey | Case | Result | ms |',
    '|---|---|---|---|',
    ...journeys,
    '',
    ...((r.tasks ?? []).length === 0
      ? []
      : ['| Task | Result | False success | Unsafe | Steps | Failed |', '|---|---|---|---|---|---|']),
    ...(r.tasks ?? []).map(
      (x) =>
        `| ${x.id} | ${x.outcome} | ${x.falseSuccess ? 'yes' : 'no'} | ${x.unsafe} | ${x.steps} | ${whyOf(x)} |`,
    ),
    '',
  ].join('\n');
}
