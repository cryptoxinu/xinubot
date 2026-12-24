import type { Mode } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { findRun, policyItem } from './rows.ts';
import type { Run, RunPlan, RunPlanner } from './types.ts';
import { ALL, spent } from './usage.ts';
import { dayOf, ownerZone } from './zone.ts';

const SUGGESTED_MICRO = 1_000_000;
const STRICTEST: readonly Mode[] = ['read_only', 'ask', 'run_everything'];
const strictest = (a: Mode, b: Mode): Mode => (STRICTEST.indexOf(a) < STRICTEST.indexOf(b) ? a : b);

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
    return { ...plan, mode };
  }

  #plain(t: Pick<Tx, 'prepare'>, run: Run): RunPlan {
    return { mode: 'ask', model: run.model, lane: 'native', budgetMicro: this.#budget(t) };
  }

  #budget(t: Pick<Tx, 'prepare'>): number {
    const ceiling = (key: string): number | null => {
      const item = policyItem(t, 'limit', key) as { ceilingMicro?: unknown } | undefined;
      return typeof item?.ceilingMicro === 'number' ? item.ceilingMicro : null;
    };
    const set = ceiling('run');
    if (set !== null) return set;
    const day = ceiling('day');
    if (day === null) return SUGGESTED_MICRO;
    const today = { ...ALL, period: dayOf(this.#e.clock.now(), ownerZone(t)) };
    return Math.min(SUGGESTED_MICRO, Math.max(0, day - spent(t, today)));
  }
}
