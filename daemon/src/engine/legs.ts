import type { Tx } from '../store/index.ts';
import { legOf } from './limits.ts';
import { legHooks } from './registry.ts';
import type { LegEnd, Run } from './types.ts';
import { restOf, takenBy } from './usage.ts';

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
  /** Its claim on money holds for the day and the month that both run since then. Without it, it keeps nothing. */
  claimFrom?: number;
}

const legOfRow = (r: Record<string, unknown>): Leg => ({
  ...{ leg: Number(r['leg']), startedAt: Number(r['started_at']) },
  ...{ steps: Number(r['steps'] ?? 0), spentMicro: Number(r['spent_micro'] ?? 0) },
  ...(r['ended_by'] === null ? {} : { endedBy: r['ended_by'] as LegEnd | 'end' }),
  ...(typeof r['checkpoint_digest'] === 'string' ? { digest: r['checkpoint_digest'] } : {}),
  ...(typeof r['reserved_from'] === 'number' ? { claimFrom: r['reserved_from'] } : {}),
});
export const legsOf = (r: Reader, runId: string): Leg[] =>
  r.prepare('SELECT * FROM run_legs WHERE run_id = ? ORDER BY leg').all([runId]).map(legOfRow);
/** The leg that this run is in. Null for one that works in none. */
export function presentLeg(r: Reader, run: Run): Leg | null {
  if (run.leg === undefined) return null;
  const row = r.prepare('SELECT * FROM run_legs WHERE run_id = ? AND leg = ?').get([run.id, run.leg]);
  return row === undefined ? null : legOfRow(row);
}

export function openLeg(t: Tx, runId: string, leg: number, now: number): void {
  t.prepare(
    'INSERT INTO run_legs (run_id, leg, started_at, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
  ).run([runId, leg, now, now]);
}

// -- The claim of a leg on money (rule 4). `Budgets.claim` and `Budgets.renew` alone give one.

/** The present leg of this run, when it can have a claim: open, and not the first, as nobody knows what one costs then. */
export function claimingLeg(r: Reader, run: Run): Leg | null {
  const leg = presentLeg(r, run);
  return leg === null || leg.leg === 1 || leg.endedBy !== undefined ? null : leg;
}
/** What the present leg may still cost, for the day and the month that both run since then. */
export function restSince(r: Reader, run: Run, since: number): number {
  const leg = claimingLeg(r, run);
  return leg === null ? 0 : restOf(r, { runId: run.id, leg: leg.leg, most: worstLeg(r, run.id), since });
}
/** From here on no other run gets what this leg keeps, until it is over or lets go of it. */
export const setClaim = (t: Tx, runId: string, from: number): void =>
  void t
    .prepare('UPDATE run_legs SET reserved_from = ? WHERE run_id = ? AND ended_at IS NULL')
    .run([from, runId]);
export const letGo = (t: Tx, runId: string): void =>
  void t
    .prepare('UPDATE run_legs SET reserved_from = NULL WHERE run_id = ? AND ended_at IS NULL')
    .run([runId]);
/**
 * The runs whose present leg has a claim, or shall have one because it is at work, in the order in which those legs were
 * opened. That is the one order in which money is given out, whoever began first and whoever asks.
 */
export const claimants = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT l.run_id AS id FROM run_legs l JOIN runs r ON r.id = l.run_id
       WHERE l.ended_at IS NULL AND l.leg > 1 AND (r.state = 'running' OR l.reserved_from IS NOT NULL)
       ORDER BY l.rowid`,
    )
    .all()
    .map((x) => String(x['id']));

const stepsIn = (r: Reader, run: Run): number =>
  Number(
    r.prepare('SELECT count(*) AS n FROM steps WHERE run_id = ? AND leg = ?').get([run.id, legOf(run)])?.[
      'n'
    ],
  );

/** Closes the present leg, once: how it ended first is how it ended. */
export function closeLeg(t: Tx, run: Run, by: LegEnd | 'end', now: number): void {
  if (run.leg === undefined) return;
  const own = takenBy(t, { runId: run.id, leg: legOf(run), since: 0 });
  const { changes } = t
    .prepare(
      `UPDATE run_legs SET ended_at = ?, ended_by = ?, steps = ?, spent_micro = ?
     WHERE run_id = ? AND leg = ? AND ended_at IS NULL`,
    )
    .run([now, by, stepsIn(t, run), own.settled + own.held, run.id, run.leg]);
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
