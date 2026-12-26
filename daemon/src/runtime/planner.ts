import type { MessageBlock } from '@xinu/proto';
import { isOwnersTurn } from '../engine/rows.ts';
import type { Run, RunPlan, RunPlanner } from '../engine/types.ts';
import { automationWork } from '../engine/module.ts';
import { ALL, spent } from '../engine/usage.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { ModelRef } from '../models/types.ts';
import { ceilingOf, runCeiling } from '../policy/signed-items.ts';
import type { Clock } from '../ports.ts';
import { modeOf } from '../policy/settings.ts';
import { modelsInForce } from '../prompt/built-in-sources.ts';
import type { BotModel } from '../prompt/types.ts';
import type { Store, Tx } from '../store/index.ts';
import { saidIn } from './history.ts';
import { FULL_VOICE, messageParts } from './input.ts';

const SUGGESTED_MICRO = 1_000_000;
/** What the owner asked for may be long work: so many times the usual (rule 15 of L87). */
const LONG = 5;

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
  readonly #lane: (model: ModelRef) => Run['lane'] | null;
  readonly #laneModel: (run: Run) => ModelRef | null;

  constructor(o: {
    store: () => Store;
    clock: Clock;
    models?: () => BotModels | null;
    /**
     * The non-native lane a model asks for, or null for the native loop. Chosen from the model's profile, so a plan
     * sign-in whose runtime is installed and ready runs on the subscription lane (R-147, audit N1).
     */
    lane?: (model: ModelRef) => Run['lane'] | null;
    /**
     * The model whose lane the run should follow: the first model the owner's choice actually resolves to for this
     * talk, passed through the breakers, and only for an attended root turn (audit LN-5, LN-6). It returns null — so
     * the run stays on the native loop — for an unattended or child turn, and whenever the plan sign-in is held or
     * passed over, so a limit or a lapse falls to the native lane with its next model rather than failing (LN-6).
     * The default, used where model-control is not wired, follows the bot's own primary model under the same gate.
     */
    laneModel?: (run: Run) => ModelRef | null;
  }) {
    this.#models = o.models ?? (() => null);
    this.#store = o.store;
    this.#clock = o.clock;
    this.#lane = o.lane ?? (() => null);
    this.#laneModel =
      o.laneModel ??
      ((run: Run): ModelRef | null => {
        if (!isOwnersTurn(run)) return null;
        return this.#models()?.of(run.bot, run.space)?.primary ?? null;
      });
  }

  plan(run: Run): RunPlan {
    const store = this.#store();
    const own = this.#models();
    const models = own === null ? modelsInForce(store, run.space) : own.of(run.bot, run.space);
    const model = models?.primary;
    // The lane follows the resolved choice (attended root turns only); a non-plan or held choice stays native (LN-5/6).
    const laneModel = this.#laneModel(run);
    const lane = laneModel === null ? 'native' : (this.#lane(laneModel) ?? 'native');
    // What the owner asked for, and nobody else: the engine adds the runs that a mandate stands behind.
    const inLegs = run.source === 'owner' && run.link === undefined && run.automation === undefined;
    return {
      ...{ mode: store.readTx((r) => modeOf(r, run.bot)), lane, inLegs },
      budgetMicro: this.#budget(run, inLegs ? LONG * SUGGESTED_MICRO : SUGGESTED_MICRO),
      model: model === undefined ? run.model : `${model.provider}/${model.model}`,
    };
  }

  /**
   * The owner's limit for a run, else the usual one, and never more than is left of the day. An automation says itself
   * what one of its runs may cost (rule 22), and that takes the place of the usual one.
   */
  #budget(run: Run, suggested: number): number {
    return this.#store().readTx((r) => {
      const own = automationWork(r, run)?.perRunMicro;
      const ceiling = runCeiling(r, () => {
        const usual = own ?? suggested;
        const day = ceilingOf(r, 'day');
        if (day === null) return usual;
        const today = { ...ALL, period: dayOf(this.#clock.now(), ownerZone(r)) };
        return Math.min(usual, Math.max(0, day - spent(r, today)));
      });
      return Math.min(own ?? ceiling, ceiling);
    });
  }

  /** A program can write as a `cli` device (R-264), and a device that was disowned was never the owner's. */
  words(r: Pick<Tx, 'prepare'>, messageId: string): { text: string; at: number } | null {
    const row = r
      .prepare(
        `SELECT m.blocks, m.created_at, d.kind, d.disowned_at FROM messages m JOIN devices d ON d.id = m.device_id
         WHERE m.id = ? AND m.role = 'owner' AND m.source = 'owner'`,
      )
      .get([messageId]);
    if (row === undefined || row['disowned_at'] !== null || !FULL_VOICE.has(String(row['kind']))) return null;
    const text = saidIn(messageParts(JSON.parse(String(row['blocks'])) as MessageBlock[]))
      .flatMap((s) => (s.by === 'owner' ? [s.text] : []))
      .join('\n');
    return text === '' ? null : { text, at: Number(row['created_at']) };
  }
}
