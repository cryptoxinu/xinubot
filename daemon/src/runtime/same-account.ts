import type { Reader } from '../engine/rows.ts';
import type { ModelRef, PlanRuntime } from '../models/types.ts';
import { unique } from './context.ts';

/**
 * Whether a tool of this run has begun. Each call has its row before it runs: one of a model, one that the owner has
 * approved since, and one of a leg or of a process that is over. So no way to act goes past this.
 */
export const hasActed = (r: Reader, runId: string): boolean =>
  r.prepare("SELECT 1 FROM steps WHERE run_id = ? AND kind = 'tool' LIMIT 1").get([runId]) !== undefined;

/** A sign-in that a run has asked for its own answer. */
export interface Asked {
  provider: string;
  profile: string;
  at: number;
}
/**
 * The sign-ins that this run has asked, the last one first: every turn has its row before its prompt goes out. Only its
 * own turns count, which belong to a session. A question beside them can go to another account and moves nothing.
 */
export const askedBy = (r: Reader, runId: string): Asked[] =>
  r
    .prepare(
      `SELECT x.provider, x.profile, x.created_at FROM reservations x JOIN steps s ON s.id = x.step_id
       WHERE x.run_id = ? AND x.profile IS NOT NULL AND s.session_id IS NOT NULL ORDER BY x.rowid DESC`,
    )
    .all([runId])
    .map((x) => ({
      ...{ provider: String(x['provider']), profile: String(x['profile']) },
      at: Number(x['created_at']),
    }));

interface Parts {
  runtimeOf: (ref: ModelRef) => PlanRuntime | null;
  /** When the owner last chose between the plans of this company. */
  chosenAt: (runtime: PlanRuntime) => number;
}

/**
 * What has acted goes on at the account where it is, however long it works (R-148): of each company the plan that the run
 * has asked last stands in the place of all its plans, so that no other one takes over. Only the owner moves it, with a
 * choice that they made since, or by taking that account away; then it is the first of the chain. A model of another
 * company, or a key that the owner has listed, stays where it stands (LN-29).
 */
export function staying(
  r: Reader,
  runId: string,
  chain: readonly ModelRef[],
  { runtimeOf, chosenAt }: Parts,
): (refs: readonly ModelRef[]) => ModelRef[] {
  if (!hasActed(r, runId)) return (refs) => [...refs];
  const asked = askedBy(r, runId).map(({ provider, profile, at }) => ({
    ...{ ref: { provider, model: '', profile }, at },
  }));
  const homes = new Map<PlanRuntime, ModelRef>();
  for (const ref of chain) {
    const runtime = runtimeOf(ref);
    if (runtime === null || homes.has(runtime)) continue;
    // None: the run has not been at this company, or its account there has been taken away.
    const last = asked.find((x) => runtimeOf(x.ref) === runtime);
    if (last !== undefined) homes.set(runtime, chosenAt(runtime) > last.at ? ref : last.ref);
  }
  return (refs) =>
    unique(
      refs.map((ref) => {
        const runtime = runtimeOf(ref);
        const home = runtime === null ? undefined : homes.get(runtime);
        return home === undefined ? ref : { ...home, model: ref.model };
      }),
    );
}
