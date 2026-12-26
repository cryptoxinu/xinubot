import type { Mode } from '@xinu/proto';
import { ceilingOf, runCeiling } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { isNews } from './links.ts';
import { findRun } from './rows.ts';
import type { Run, RunPlan, RunPlanner } from './types.ts';
import { ALL, spent } from './usage.ts';
import { dayOf, ownerZone } from './zone.ts';

const SUGGESTED_MICRO = 1_000_000;
const STRICTEST: readonly Mode[] = ['read_only', 'ask', 'run_everything'];
export const strictest = (a: Mode, b: Mode): Mode => (STRICTEST.indexOf(a) < STRICTEST.indexOf(b) ? a : b);

const isRoot = (run: Run): boolean => run.link === undefined && run.parentId === undefined;

/** Asks the planner of the agent loop, or plans by itself, and never lets a run have more than those above it. */
export class Planning {
  readonly #e: Engine;

  constructor(e: Engine) {
    this.#e = e;
  }

  planFor(t: Pick<Tx, 'prepare'>, run: Run): RunPlan {
    const planner: RunPlanner = this.#e.h.optional('planner') ?? { plan: (r) => this.#plain(t, r) };
    const plan = planner.plan(run);
    let mode = plan.mode;
    // A run has stored the strictest mode above it when it started, so its parent is enough (SEC-023).
    const parent = run.parentId === undefined ? null : findRun(t, run.parentId);
    if (parent !== null) mode = strictest(mode, parent.mode);
    if (run.automation !== undefined) mode = strictest(mode, 'ask');
    if (run.link === undefined || isNews(run))
      // What the owner has signed a mandate for may be long work too (rule 1 of L87).
      return { ...plan, mode, ...(run.mandate !== undefined && isRoot(run) ? { inLegs: true } : {}) };
    // The mode and the money that it was given when it was made hold, however long ago that was.
    const { budgetMicro } = run;
    return {
      ...plan,
      // What another run began is one leg, and its limit ends it (R-506, point 5).
      inLegs: false,
      mode: strictest(strictest(mode, run.mode), 'ask'),
      budgetMicro: budgetMicro === 0 ? plan.budgetMicro : Math.min(plan.budgetMicro, budgetMicro),
    };
  }

  #plain(t: Pick<Tx, 'prepare'>, run: Run): RunPlan {
    return { mode: 'ask', model: run.model, lane: 'native', budgetMicro: this.#budget(t) };
  }

  #budget(t: Pick<Tx, 'prepare'>): number {
    return runCeiling(t, () => {
      const day = ceilingOf(t, 'day');
      if (day === null) return SUGGESTED_MICRO;
      const today = { ...ALL, period: dayOf(this.#e.clock.now(), ownerZone(t)) };
      return Math.min(SUGGESTED_MICRO, Math.max(0, day - spent(t, today)));
    });
  }
}
