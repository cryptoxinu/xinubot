import type { Run } from '../engine/types.ts';
import { Registry } from '../registry.ts';
import type { AgentRuntime } from './types.ts';

/** What runs the turns of a lane (`runs.lane`). `native` is the loop of this folder. */
export const runtimes = new Registry<Run['lane'], () => AgentRuntime>('runtime');

/** In `wire` only. `make` gives a new instance for each turn. */
export function registerRuntime(lane: Run['lane'], make: () => AgentRuntime): void {
  runtimes.add(lane, make);
}
