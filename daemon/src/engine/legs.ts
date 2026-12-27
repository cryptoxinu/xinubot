import type { Tx } from '../store/index.ts';
import { legOf } from './limits.ts';
import { legHooks } from './registry.ts';
import type { LegEnd, Run } from './types.ts';
import { KEEPS, ofTree, spent, takenBy } from './usage.ts';

type Reader = Pick<Tx, 'prepare'>;

/** Steps that may follow the end of a leg: the turn that writes its checkpoint, and what a crash makes of it again. */
const ASIDE_STEPS = 12;

export interface Kept {
  micro: number;
  from: number;
}
/** A row of `run_legs`. `endedBy` is `end` when the run was over with it. */
export interface Leg {
  leg: number;
  startedAt: number;
  endedBy?: LegEnd | 'end';
  /** The steps that counted, without those of its checkpoint. */
  steps: number;
  digest?: string;
  spentMicro: number;
  /** What it keeps, for the day and the month that both ran at `from`. Without it, it has never kept anything. */
  reserved?: Kept;
}

const legOfRow = (r: Record<string, unknown>): Leg => ({
  ...{ leg: Number(r['leg']), startedAt: Number(r['started_at']) },
  ...{ steps: Number(r['steps'] ?? 0), spentMicro: Number(r['spent_micro'] ?? 0) },
  ...(r['ended_by'] === null ? {} : { endedBy: r['ended_by'] as LegEnd | 'end' }),
  ...(typeof r['checkpoint_digest'] === 'string' ? { digest: r['checkpoint_digest'] } : {}),
  ...(typeof r['reserved_micro'] === 'number'
    ? { reserved: { micro: r['reserved_micro'], from: Number(r['reserved_from']) } }
    : {}),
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
 * `keeps`: what the leg may cost. From here on no other run gets that, until the leg is over, and it ends with the row:
 * nobody has to give it back. The first leg keeps nothing, as nobody knows yet what one costs.
 */
export function openLeg(t: Tx, runId: string, leg: number, now: number, keeps?: Kept): void {
  t.prepare(
    `INSERT INTO run_legs (run_id, leg, started_at, created_at, reserved_micro, reserved_from)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
  ).run([runId, leg, now, now, keeps?.micro ?? null, keeps?.from ?? null]);
}
/** The present leg of this run, when it is one that keeps money: under way, and not the first. */
export function keepingLeg(r: Reader, run: Run): Leg | null {
  const leg = presentLeg(r, run);
  return leg === null || leg.leg === 1 || leg.endedBy !== undefined ? null : leg;
}
/** What it keeps from now on, for this day and this month. */
export function keepIn(t: Tx, run: Run, { micro, from }: Kept): void {
  t.prepare('UPDATE run_legs SET reserved_micro = ?, reserved_from = ? WHERE run_id = ? AND leg = ?').run([
    ...[micro, from, run.id, legOf(run)],
  ]);
}
/**
 * What the present leg keeps in the day and the month that both run since `from`, and what is left of that for requests
 * still to come. An open request of an earlier day or month is paid there, and nobody knows yet what it will cost: nothing
 * is taken off for it here, so its bill never gives the leg more.
 */
export function shareOf(r: Reader, run: Run, from: number): { micro: number; rest: number } {
  const leg = keepingLeg(r, run);
  if (leg === null) return { micro: 0, rest: 0 };
  const since = (at: number): { settled: number; held: number } =>
    takenBy(r, { runId: run.id, leg: leg.leg, from: at });
  const here = since(from);
  const { reserved } = leg;
  if (reserved === undefined) {
    // From before there were reservations: it may cost what the dearest one did, and its requests do not say their leg.
    const rest = Math.max(0, worstLeg(r, run.id) - spentSince(r, run));
    return { micro: rest + here.settled + here.held, rest };
  }
  const before = reserved.from === from ? 0 : Math.max(0, since(reserved.from).settled - here.settled);
  const micro = Math.max(0, reserved.micro - before);
  return { micro, rest: Math.max(0, micro - here.settled - here.held) };
}
/** The runs whose present leg may keep money, those that began it first before the others. */
export const keepingRuns = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT l.run_id AS id FROM run_legs l JOIN runs r ON r.id = l.run_id
       WHERE l.ended_at IS NULL AND l.leg > 1 AND ${KEEPS} ORDER BY l.rowid`,
    )
    .all()
    .map((x) => String(x['id']));

/** What the run has spent since its last leg was closed. */
const spentSince = (r: Reader, run: Run): number =>
  Math.max(
    0,
    legsOf(r, run.id).reduce((n, l) => (l.leg < legOf(run) ? n - l.spentMicro : n), spent(r, ofTree(run.id))),
  );

const stepsIn = (r: Reader, run: Run): number =>
  Number(
    r.prepare('SELECT count(*) AS n FROM steps WHERE run_id = ? AND leg = ?').get([run.id, legOf(run)])?.[
      'n'
    ],
  );

/** Closes the present leg, once: how it ended first is how it ended. */
export function closeLeg(t: Tx, run: Run, by: LegEnd | 'end', now: number): void {
  if (run.leg === undefined) return;
  // Less by both when a request of an earlier leg has cost less than was held for it, so its own requests count as well.
  const own = takenBy(t, { runId: run.id, leg: legOf(run), from: 0 });
  const cost = Math.max(spentSince(t, run), own.settled + own.held);
  const { changes } = t
    .prepare(
      `UPDATE run_legs SET ended_at = ?, ended_by = ?, steps = ?, spent_micro = ?
     WHERE run_id = ? AND leg = ? AND ended_at IS NULL`,
    )
    .run([now, by, stepsIn(t, run), cost, run.id, run.leg]);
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
