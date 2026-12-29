import type { NoticeTurn } from './noticing.ts';
import type { Run } from '../engine/types.ts';
import type { ModelRef, PlanRuntime } from '../models/types.ts';
import { Registry } from '../registry.ts';
import type { AgentRuntime } from './types.ts';

/** Makes what runs one turn. `first`: the model that is asked first. */
export type MakeRuntime = (first?: ModelRef) => AgentRuntime;

/** What runs the turns of a lane (`runs.lane`). `native` is the loop of this folder. */
export const runtimes = new Registry<Run['lane'], MakeRuntime>('runtime');

/** In `wire` only. `make` gives a new instance for each turn. */
export function registerRuntime(lane: Run['lane'], make: MakeRuntime): void {
  runtimes.add(lane, make);
}

/** One vendor's program on the owner's plan. Several can stand beside each other, all on the lane `runtime`. */
export interface PlanLane {
  /** A new instance for one run, which this model of the plan is to answer. */
  make(ref: ModelRef): AgentRuntime;
  notice?(ref: ModelRef, turn: NoticeTurn): Promise<string | null>;
  /** Its program is installed, whole and loaded. */
  ready(): boolean;
  /** The owner has signed that this sign-in bills the plan alone, and nothing since has shown otherwise. */
  billingSafe(profile: string): boolean;
  /** Until when a reached limit holds this sign-in back; null when none does. */
  planLimited(profile: string): number | null;
}
export const planLanes = new Registry<PlanRuntime, PlanLane>('plan lane');

/** In `wire` only. */
export function registerPlanLane(runtime: PlanRuntime, lane: PlanLane): void {
  planLanes.add(runtime, lane);
}
