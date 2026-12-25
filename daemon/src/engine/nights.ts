import type { Tx } from '../store/index.ts';

/** In `meta`: the night before the last one that counted (see `retention/night.ts`). */
export const COUNTED = 'night_at';

/**
 * The time that has passed for certain. A clock that jumps ahead makes everything old at once, so whoever deletes for good
 * what the owner was promised for some days asks this and not the clock alone.
 */
export const sureTime = (r: Pick<Tx, 'prepare'>, now: number): number =>
  Math.min(
    now,
    Number(r.prepare('SELECT value FROM meta WHERE key = ?').get([COUNTED])?.['value'] ?? -Infinity),
  );
