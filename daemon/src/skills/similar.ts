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
   * whoever provides this brings the numbers of its model to that scale. Null for a text that it does not know yet, and
   * in the place of all when it cannot tell now.
   */
  near(
    said: string,
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly (number | null)[] | null>;
  /**
   * All sentences by which a skill can be found, so that nothing of a skill is made at a question. What is not among them
   * any more is forgotten. `soon`: one was just saved, and they are made now instead of when the model wakes next.
   */
  know(texts: readonly string[], o: { soon: boolean }): void;
}
declare module '../host.ts' {
  interface PortMap {
    similar: Similar;
  }
}

/** A message of the owner waits no longer than this for a hint. */
export const SIMILAR_MS = 50;

/**
 * The sentences that tell what a skill is for, and what it is not for. Of one that a stranger wrote only the owner's own
 * line counts: its author chose its name, and could choose one that is near to everything.
 */
export function sentencesOf({ name, about, ownersLine: line }: Findable): {
  to: string[];
  against: readonly string[];
} {
  if (line !== undefined) return { to: line === '' ? [] : [line], against: [] };
  return {
    to: [about.title || name.replaceAll('-', ' '), about.description, ...about.when],
    against: about.notFor,
  };
}

/**
 * How near each skill is, and how near what it is not for; null when nobody can tell in time, and for a skill of which not
 * every sentence is known yet.
 */
export async function nearness(
  o: { similar: Similar | null; clock: Clock; failed: (e: unknown) => void },
  said: string,
  skills: readonly Findable[],
): Promise<(Nearness | null)[] | null> {
  if (o.similar === null) return null;
  const texts = skills.map(sentencesOf);
  const all = texts.flatMap((t) => [...t.to, ...t.against]);
  if (all.length === 0) return null;
  const stop = new AbortController();
  let near: readonly (number | null)[] | null;
  try {
    const asked = Promise.try(() => o.similar?.near(said, all, stop.signal) ?? null);
    near = await withDeadline(o.clock, SIMILAR_MS, asked, () => new Late());
  } catch (e) {
    if (!(e instanceof Late)) o.failed(e);
    return null;
  } finally {
    stop.abort();
  }
  if (near === null || near.length !== all.length || !near.every((n) => n === null || Number.isFinite(n)))
    return null;
  const numbers = near;
  let at = 0;
  /** Null when one of them is not known: half of what a skill says could be the half that it is not for. */
  const most = (n: number): number | null => {
    const part = numbers.slice(at, (at += n));
    return part.reduce<number | null>((m, x) => (m === null || x === null ? null : Math.max(m, x)), 0);
  };
  return texts.map((t) => {
    const [to, against] = [most(t.to.length), most(t.against.length)];
    return t.to.length === 0 || to === null || against === null ? null : { to, against };
  });
}
class Late extends Error {}
