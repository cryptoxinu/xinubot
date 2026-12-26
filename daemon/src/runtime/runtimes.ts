import type { Run } from '../engine/types.ts';
import type { ModelRef } from '../models/types.ts';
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
