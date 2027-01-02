/**
 * Which plan accounts a run has gone to for its answer (R-148). It is written before the program of a plan is started, so
 * an account whose program never becomes ready, or that is held back before its turn, counts like one that has reached
 * its limit in the middle of it. It outlasts a wait and a restart, and goes with the run.
 */
import type { Tx } from '../store/index.ts';

type Reader = Pick<Tx, 'prepare'>;

/** An account that a run has asked for its own answer, and when last. */
export interface Asked {
  provider: string;
  profile: string;
  at: number;
}

const KEY = 'plans_asked:';

/** Those noted for this run, the last one first. */
export function plansAsked(r: Reader, runId: string): Asked[] {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([KEY + runId]);
  return row === undefined ? [] : (JSON.parse(String(row['value'])) as Asked[]);
}

export function notePlanAsked(t: Tx, runId: string, { provider, profile, at }: Asked): void {
  const others = plansAsked(t, runId).filter((x) => x.provider !== provider || x.profile !== profile);
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([KEY + runId, JSON.stringify([{ provider, profile, at }, ...others]), at]);
}

/** The run has ended, so nobody takes over from anybody in it. */
export function dropPlansAsked(t: Tx, runId: string): void {
  t.prepare('DELETE FROM meta WHERE key = ?').run([KEY + runId]);
}

/** At a start, after a crash or a restore: what was noted for a run that is over or gone. */
export function sweepPlansAsked(t: Tx): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB '${KEY}*'
       AND substr(key, ${KEY.length + 1}) NOT IN (SELECT id FROM runs WHERE ended_at IS NULL)`,
  ).run([]);
}
