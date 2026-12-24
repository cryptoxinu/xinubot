import { withDeadline } from '../clock.ts';
import type { Clock } from '../ports.ts';
import { type Findable, type Nearness } from './find.ts';

/**
 * Tells how near other texts are in meaning to what the owner said, by a model on this Mac. Nobody has to provide it:
 * without it, and when it is late or fails, a skill is found by words alone.
 */
export interface Similar {
  /**
   * For each text a number from 0, nothing in common, to 1, the same wish. From 0.55 on it counts as the same wish, so
   * whoever provides this brings the numbers of its model to that scale. Null when it cannot tell now.
   */
  near(said: string, texts: readonly string[], signal: AbortSignal): Promise<readonly number[] | null>;
}
declare module '../host.ts' {
  interface PortMap {
    similar: Similar;
  }
}

/** A message of the owner waits no longer than this for a hint. */
export const SIMILAR_MS = 50;

/** How near each skill is, and how near what it is not for; null when nobody can tell in time. */
export async function nearness(
  o: { similar: Similar | null; clock: Clock; failed: (e: unknown) => void },
  said: string,
  skills: readonly Findable[],
): Promise<Nearness[] | null> {
  if (o.similar === null || skills.length === 0) return null;
  const texts = skills.map(({ name, about }) => ({
    to: [about.title || name.replaceAll('-', ' '), about.description, ...about.when],
    against: about.notFor,
  }));
  const all = texts.flatMap((t) => [...t.to, ...t.against]);
  const stop = new AbortController();
  let near: readonly number[] | null;
  try {
    const asked = Promise.try(() => o.similar?.near(said, all, stop.signal) ?? null);
    near = await withDeadline(o.clock, SIMILAR_MS, asked, () => new Late());
  } catch (e) {
    if (!(e instanceof Late)) o.failed(e);
    return null;
  } finally {
    stop.abort();
  }
  if (near === null || near.length !== all.length || !near.every((n) => Number.isFinite(n))) return null;
  const numbers = near;
  let at = 0;
  const most = (n: number): number => Math.max(0, ...numbers.slice(at, (at += n)));
  return texts.map((t) => ({ to: most(t.to.length), against: most(t.against.length) }));
}
class Late extends Error {}
