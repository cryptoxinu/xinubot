import type { Tx } from '../store/index.ts';
import { legOf } from './limits.ts';
import { legHooks } from './registry.ts';
import type { LegEnd, Run } from './types.ts';
import { ofTree, spent } from './usage.ts';

type Reader = Pick<Tx, 'prepare'>;

/** Steps that may follow the end of a leg: the turn that writes its checkpoint, and what a crash makes of it again. */
const ASIDE_STEPS = 12;

/** A row of `run_legs`. `endedBy` is `end` when the run was over with it. */
export interface Leg {
  leg: number;
  startedAt: number;
  endedBy?: LegEnd | 'end';
  /** The steps that counted, without those of its checkpoint. */
  steps: number;
  digest?: string;
  spentMicro: number;
  /** Up to this total of the run its money is kept for it. */
  reservedTo?: number;
}

const legOfRow = (r: Record<string, unknown>): Leg => ({
  ...{ leg: Number(r['leg']), startedAt: Number(r['started_at']) },
  ...{ steps: Number(r['steps'] ?? 0), spentMicro: Number(r['spent_micro'] ?? 0) },
  ...(r['ended_by'] === null ? {} : { endedBy: r['ended_by'] as LegEnd | 'end' }),
  ...(typeof r['checkpoint_digest'] === 'string' ? { digest: r['checkpoint_digest'] } : {}),
  ...(typeof r['reserved_to_micro'] === 'number' ? { reservedTo: r['reserved_to_micro'] } : {}),
});
export const legsOf = (r: Reader, runId: string): Leg[] =>
  r.prepare('SELECT * FROM run_legs WHERE run_id = ? ORDER BY leg').all([runId]).map(legOfRow);
/** The leg that this run is in. Null for one that works in none. */
export function presentLeg(r: Reader, run: Run): Leg | null {
  if (run.leg === undefined) return null;
  const row = r.prepare('SELECT * FROM run_legs WHERE run_id = ? AND leg = ?').get([run.id, run.leg]);
  return row === undefined ? null : legOfRow(row);
}

/**
 * `keepsMicro`: what the leg may cost. From here on no other run gets that, until the leg is over, and it ends with the row:
 * nobody has to give it back. The first leg keeps nothing, as nobody knows yet what one costs.
 */
export function openLeg(t: Tx, runId: string, leg: number, now: number, keepsMicro = 0): void {
  t.prepare(
    `INSERT INTO run_legs (run_id, leg, started_at, created_at, reserved_to_micro) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
  ).run([runId, leg, now, now, keepsMicro === 0 ? null : spent(t, ofTree(runId)) + keepsMicro]);
}
/** What is left of that for the present leg. */
export const keptOf = (r: Reader, run: Run): number => {
  const leg = presentLeg(r, run);
  if (leg?.reservedTo === undefined || leg.endedBy !== undefined) return 0;
  return Math.max(0, leg.reservedTo - spent(r, ofTree(run.id)));
};

const stepsIn = (r: Reader, run: Run): number =>
  Number(
    r.prepare('SELECT count(*) AS n FROM steps WHERE run_id = ? AND leg = ?').get([run.id, legOf(run)])?.[
      'n'
    ],
  );

/** Closes the present leg, once: how it ended first is how it ended. */
export function closeLeg(t: Tx, run: Run, by: LegEnd | 'end', now: number): void {
  if (run.leg === undefined) return;
  const before = legsOf(t, run.id).reduce((n, l) => (l.leg < legOf(run) ? n + l.spentMicro : n), 0);
  const { changes } = t
    .prepare(
      `UPDATE run_legs SET ended_at = ?, ended_by = ?, steps = ?, spent_micro = ?
     WHERE run_id = ? AND leg = ? AND ended_at IS NULL`,
    )
    .run([now, by, stepsIn(t, run), Math.max(0, spent(t, ofTree(run.id)) - before), run.id, run.leg]);
  if (changes === 1 && by !== 'end') for (const hook of legHooks()) hook(t, run.id);
}

/** Whether one more step for the checkpoint may begin: only after the end of the leg, and never many. */
export function mayStepAside(r: Reader, run: Run): boolean {
  const leg = presentLeg(r, run);
  return leg?.endedBy !== undefined && stepsIn(r, run) - leg.steps < ASIDE_STEPS;
}

/** The most that a leg of this run has cost, which the next one may cost as well. */
export const worstLeg = (r: Reader, runId: string): number =>
  Math.max(0, ...legsOf(r, runId).map((l) => l.spentMicro));
