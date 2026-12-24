import { type Metric, budgetOf } from './metrics.ts';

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
  metrics: Metric[];
  journeys: JourneyRow[];
}

export const FAR = 0.1;
export const FAR_WHEN_IT_SWINGS = 0.3;

export type Change = 'better' | 'worse' | 'same' | 'none';
/** Against the baseline: `worse` is more than 10 percent, or 30 for what swings by itself (rule 20). */
export function changeOf(now: Metric, then: Metric | undefined): { change: Change; by: number | null } {
  if (now.value === null || then === undefined || then.value === null) return { change: 'none', by: null };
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

/** Failures first. It holds ids, numbers and places alone (rule 22). */
export function tableOf(r: Results, previous: Results | null, baseline: Results | null): string {
  const of = (x: Results | null, id: string): Metric | undefined => x?.metrics.find((m) => m.id === id);
  const rows = [...r.metrics]
    .sort((a, b) => ORDER[a.status] - ORDER[b.status])
    .map((m) => {
      const { change, by } = changeOf(m, of(baseline, m.id));
      const moved =
        by === null ? '–' : `${change} ${Number.isFinite(by) ? `${(by * 100).toFixed(0)}%` : 'from 0'}`;
      const cells = [
        ...[
          m.id,
          gateText(m),
          number(m.value),
          previous === null ? 'none' : number(of(previous, m.id)?.value ?? null),
        ],
        ...[baseline === null ? 'none' : number(of(baseline, m.id)?.value ?? null), moved],
        ...[m.reason === undefined ? m.status : `${m.status}: ${m.reason}`, m.place, m.unit],
      ];
      return `| ${cells.join(' | ')} |`;
    });
  const journeys = r.journeys.map(
    (j) => `| ${j.id} | ${j.case} | ${j.ok ? (j.full ? 'pass' : 'part') : 'FAIL'} | ${j.ms} |`,
  );
  return [
    `Commit ${r.commit}, seed ${r.seed}`,
    '',
    '| Budget | Gate | This run | Previous | Baseline | Change | Status | Place | Unit |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    '| Journey | Case | Result | ms |',
    '|---|---|---|---|',
    ...journeys,
    '',
  ].join('\n');
}
