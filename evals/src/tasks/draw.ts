import type { Draw } from './task.ts';

/** The seed that the runner hands on, or a new one. A test prints it, so that a run that failed can be had again. */
export const seedOfRun = (): number => Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);

/** Everything that a task draws, in an order that the seed alone decides. */
export function drawFrom(seed: number): Draw {
  let state = seed >>> 0;
  return (from, to) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return from + (((n ^ (n >>> 14)) >>> 0) % (to - from + 1));
  };
}
