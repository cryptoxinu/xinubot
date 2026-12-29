/**
 * The ONE queued-owner check the plan runtimes' gate and the lease engine's wait-end both ask (R-637 point 5). A run the
 * owner did not start must wait not only while the owner is working or waiting on the sign-in (`ownerBusyOn`, read from
 * the rows alone), but also while an attended owner message sits QUEUED on a sign-in of the same company before it has
 * started and stamped its `plan_account`. The start of the wait (the runtime gate) and its end (the engine) must ask the
 * SAME question, or a queued owner message would let the engine wake a parked run, refuse it, park it again, and so on at
 * the lease loop's pace until the deadline — the flap. So both ask here.
 *
 * It resolves a queued run the owner's own way (the planner), nesting reads inside whatever transaction it is called in.
 * `Store.readTx` is reentrant inside a write transaction (it opens no new transaction, only READ_ONLY statements), and the
 * engine already calls `planner.plan` — which reads the same way — inside its write tx, so this is safe to run from
 * `waits.ts`. It writes nothing and makes no model call. False when no planner is wired (there is no plan lane at all).
 */
import { queuedOwnerOn } from '../engine/plan-busy.ts';
import { readRun } from '../engine/rows.ts';
import type { Host } from '../host.ts';
import { planSignInOf } from '../models/profiles.ts';
import type { Tx } from '../store/index.ts';

declare module '../host.ts' {
  interface PortMap {
    /** The engine asks this at a wait's end so it ends the wait on the same terms the gate began it on (R-637 point 5). */
    planBusyQueued: (r: Pick<Tx, 'prepare'>, account: string, exceptRunId: string) => boolean;
    /** A quota wait can end before the vendor reset if the chain has another answer now. */
    planQuotaReady: (r: Pick<Tx, 'prepare'>, id: string) => boolean;
    /** Whether the share of the day is still used up for a run that waits for the next one (R-718). */
    planShareUsed: (
      r: Pick<Tx, 'prepare'>,
      run: { id: string; attended: boolean },
      account: string,
    ) => boolean;
  }
}

/**
 * Whether an attended owner run is queued on a sign-in of the same company as `account`, as the planner resolves it now.
 * The company of a sign-in is its plan provider, or the sign-in itself when it is no plan (so a key never collides with a
 * plan). `account` and every resolved account here are real plan sign-ins, so that fallback is never reached in practice.
 */
export function planQueuedBusyIn(
  r: Pick<Tx, 'prepare'>,
  h: Host,
  account: string,
  exceptRunId: string,
): boolean {
  const planner = h.optional('planner');
  if (planner === null) return false;
  const companyOf = (profile: string): string => planSignInOf(h.store, profile)?.provider ?? profile;
  return queuedOwnerOn(r, account, exceptRunId, companyOf, (id) => {
    const plan = planner.plan(readRun(r, id));
    return plan.lane === 'runtime' ? (plan.planAccount ?? null) : null;
  });
}
