import type { Engine } from './engine.ts';

const STEPS_MS = [1000, 10_000, 60_000] as const;

/**
 * Calls `fn` later, when something could not be written: after 1 s, then after 10 s, then once a minute, by how often it
 * has `failed` before. A full disk is not asked again and again, and what it kept from being written is not lost.
 */
export function tryLater(e: Engine, key: string, failed: number, fn: () => void): void {
  const wait = STEPS_MS[Math.min(failed, STEPS_MS.length - 1)] ?? STEPS_MS[2];
  e.wakes.set(key, e.clock.now() + wait, fn);
}
