import type { Run, RunPlan, RunPlanner } from '../engine/types.ts';
import { ALL, spent } from '../engine/usage.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { ceilingOf, runCeiling } from '../policy/signed-items.ts';
import type { Clock } from '../ports.ts';
import { modeOf } from '../policy/settings.ts';
import { modelsInForce } from '../prompt/built-in-sources.ts';
import type { BotModel } from '../prompt/types.ts';
import type { Store } from '../store/index.ts';

const SUGGESTED_MICRO = 1_000_000;

/** The models of each bot in a space, from the lane that keeps the bots (L11). */
export interface BotModels {
  of(bot: string, space: string): BotModel | null;
}
declare module '../host.ts' {
  interface PortMap {
    botModels: BotModels;
  }
}

/** What each bot may do and with which model. */
export class Planner implements RunPlanner {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #models: () => BotModels | null;

  constructor(o: { store: () => Store; clock: Clock; models?: () => BotModels | null }) {
    this.#models = o.models ?? (() => null);
    this.#store = o.store;
    this.#clock = o.clock;
  }

  plan(run: Run): RunPlan {
    const store = this.#store();
    const own = this.#models();
    const models = own === null ? modelsInForce(store, run.space) : own.of(run.bot, run.space);
    const model = models?.primary;
    return {
      ...{ mode: store.readTx((r) => modeOf(r, run.bot)), lane: 'native', budgetMicro: this.#budget() },
      model: model === undefined ? run.model : `${model.provider}/${model.model}`,
    };
  }

  /** The owner's limit for a run, else the usual one, and never more than is left of the day. */
  #budget(): number {
    return this.#store().readTx((r) =>
      runCeiling(r, () => {
        const day = ceilingOf(r, 'day');
        if (day === null) return SUGGESTED_MICRO;
        const today = { ...ALL, period: dayOf(this.#clock.now(), ownerZone(r)) };
        return Math.min(SUGGESTED_MICRO, Math.max(0, day - spent(r, today)));
      }),
    );
  }
}
