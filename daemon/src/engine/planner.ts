import type { Mode } from '@xinu/proto';
import { runCeiling } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { STEPS } from './limits.ts';
import { isNews } from './links.ts';
import { findRun } from './rows.ts';
import type { Run, RunPlan, RunPlanner } from './types.ts';

const SUGGESTED_MICRO = 1_000_000;
/** A part of the work that was split off is a small one, and ends sooner than the work itself. */
const CHILD_STEPS = 30;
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
      ...(run.link === 'spawn' ? { stepLimit: Math.min(plan.stepLimit ?? STEPS, CHILD_STEPS) } : {}),
      // A question or a child is one leg, and its limit ends it (R-506, point 5). A task goes on (R-707).
      inLegs: run.link === 'handoff' && plan.inLegs === true,
      mode: strictest(strictest(mode, run.mode), 'ask'),
      budgetMicro: budgetMicro === 0 ? plan.budgetMicro : Math.min(plan.budgetMicro, budgetMicro),
    };
  }

  #plain(t: Pick<Tx, 'prepare'>, run: Run): RunPlan {
    return {
      mode: 'ask',
      model: run.model,
      lane: 'native',
      budgetMicro: runCeiling(t, () => SUGGESTED_MICRO),
    };
  }
}
