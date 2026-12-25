import type { MessageBlock } from '@xinu/proto';
import type { Run, RunPlan, RunPlanner } from '../engine/types.ts';
import { ALL, spent } from '../engine/usage.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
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
    // What the owner asked for, and nobody else: the engine adds the runs that a mandate stands behind.
    const inLegs = run.source === 'owner' && run.link === undefined && run.automation === undefined;
    return {
      ...{ mode: store.readTx((r) => modeOf(r, run.bot)), lane: 'native', inLegs },
      budgetMicro: this.#budget(inLegs ? LONG * SUGGESTED_MICRO : SUGGESTED_MICRO),
      model: model === undefined ? run.model : `${model.provider}/${model.model}`,
    };
  }

  /** The owner's limit for a run, else the usual one, and never more than is left of the day. */
  #budget(usual: number): number {
    return this.#store().readTx((r) =>
      runCeiling(r, () => {
        const day = ceilingOf(r, 'day');
        if (day === null) return usual;
        const today = { ...ALL, period: dayOf(this.#clock.now(), ownerZone(r)) };
        return Math.min(usual, Math.max(0, day - spent(r, today)));
      }),
    );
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
