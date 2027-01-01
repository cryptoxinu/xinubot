import { type Asked, plansAsked } from '../engine/plans-asked.ts';
import type { Reader } from '../engine/rows.ts';
import type { ModelRef, PlanRuntime } from '../models/types.ts';
import { unique } from './context.ts';

/**
 * Whether a tool of this run has begun. Each call has its row before it runs: one of a model, one that the owner has
 * approved since, and one of a leg or of a process that is over. So no way to act goes past this.
 */
export const hasActed = (r: Reader, runId: string): boolean =>
  r.prepare("SELECT 1 FROM steps WHERE run_id = ? AND kind = 'tool' LIMIT 1").get([runId]) !== undefined;

/**
 * The accounts that this run has asked, the last one first. The worker notes each before its program is started, and every
 * turn there has its row, which says when it was last asked. Only its own turns count, which belong to a session: a
 * question beside them can go to another account and moves nothing. What only has a row is from before there were notes.
 */
export function askedBy(r: Reader, runId: string): Asked[] {
  const noted = plansAsked(r, runId);
  const turns = r
    .prepare(
      `SELECT x.provider, x.profile, x.created_at FROM reservations x JOIN steps s ON s.id = x.step_id
       WHERE x.run_id = ? AND x.profile IS NOT NULL AND s.session_id IS NOT NULL ORDER BY x.rowid DESC`,
    )
    .all([runId])
    .map((x) => ({
      ...{ provider: String(x['provider']), profile: String(x['profile']) },
      at: Number(x['created_at']),
    }));
  const isSame = (a: Asked, b: Asked): boolean => a.provider === b.provider && a.profile === b.profile;
  return [
    ...noted.map((x) => ({ ...x, at: Math.max(x.at, turns.find((y) => isSame(x, y))?.at ?? 0) })),
    ...turns.filter((y) => !noted.some((x) => isSame(x, y))),
  ];
}

interface Parts {
  runtimeOf: (ref: ModelRef) => PlanRuntime | null;
  /** When the owner last chose between the plans of this company. */
  chosenAt: (runtime: PlanRuntime) => number;
  /** Whether the account where the run is may still be asked for it (R-736). Without it each may. */
  mayStay?: (ref: ModelRef) => boolean;
}

/**
 * What has acted goes on at the account where it is, however long it works (R-148): of each company the plan that the run
 * has asked last stands in the place of all its plans, so that no other one takes over. Only the owner moves it, with a
 * choice that they made since, by keeping the bot to another one or by taking that account away; then it is the first of
 * the chain. A model of another
 * company, or a key that the owner has listed, stays where it stands (LN-29).
 */
export function staying(
  r: Reader,
  runId: string,
  chain: readonly ModelRef[],
  { runtimeOf, chosenAt, mayStay = () => true }: Parts,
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
        const there = home === undefined ? undefined : { ...home, model: ref.model };
        return there !== undefined && mayStay(there) ? there : ref;
      }),
    );
}
