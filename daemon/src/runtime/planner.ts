import { policyItem } from '../engine/rows.ts';
import type { Run, RunPlan, RunPlanner } from '../engine/types.ts';
import { ALL, spent } from '../engine/usage.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Clock } from '../ports.ts';
import { modelsInForce } from '../prompt/built-in-sources.ts';
import type { Store } from '../store/index.ts';

const SUGGESTED_MICRO = 1_000_000;

/** What the built-in bot may do and with which model. L11 adds the mode and the runtime of each bot. */
export class Planner implements RunPlanner {
  readonly #store: () => Store;
  readonly #clock: Clock;

  constructor(o: { store: () => Store; clock: Clock }) {
    this.#store = o.store;
    this.#clock = o.clock;
  }

  plan(run: Run): RunPlan {
    const model = modelsInForce(this.#store())?.primary;
    return {
      ...{ mode: 'ask', lane: 'native', budgetMicro: this.#budget() },
      model: model === undefined ? run.model : `${model.provider}/${model.model}`,
    };
  }

  /** The owner's limit for a run, else the usual one, and never more than is left of the day. */
  #budget(): number {
    return this.#store().readTx((r) => {
      const ceiling = (key: string): number | null => {
        const item = policyItem(r, 'limit', key) as { ceilingMicro?: unknown } | undefined;
        return typeof item?.ceilingMicro === 'number' ? item.ceilingMicro : null;
      };
      const set = ceiling('run');
      if (set !== null) return set;
      const day = ceiling('day');
      if (day === null) return SUGGESTED_MICRO;
      const today = { ...ALL, period: dayOf(this.#clock.now(), ownerZone(r)) };
      return Math.min(SUGGESTED_MICRO, Math.max(0, day - spent(r, today)));
    });
  }
}
