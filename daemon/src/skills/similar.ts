import { withDeadline } from '../clock.ts';
import type { Clock } from '../ports.ts';
import { EVERYDAY } from './everyday.ts';
import type { Findable, Near } from './find.ts';

/**
 * Tells how near other texts are in meaning to what the owner said, by a model on this Mac. Nobody has to provide it:
 * without it, and when it is late or fails, a skill is found by words alone.
 */
export interface Similar {
  /**
   * For each text a number from 0, nothing in common, to 1, the same: the cosine of the two vectors. What counts as near
   * is fitted to the model that ships (`WEIGHTS` in `find.ts`). Null for a text that it does not know yet, and in the
   * place of all when it cannot tell now.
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
 * What a skill is for, in one text, and each sentence of what it is not for. Of one that a stranger wrote only the owner's
 * own line counts: its author chose its name, and could choose one that is near to everything.
 */
function sentencesOf({ name, about, ownersLine }: Findable): { to: string; against: readonly string[] } {
  if (ownersLine !== undefined) return { to: ownersLine, against: [] };
  const all = [about.title || name.replaceAll('-', ' '), about.description, ...about.when];
  const whole = all.map((x) => x.trim().replace(/\.$/, '')).filter((x) => x !== '');
  return { to: whole.join('. '), against: about.notFor };
}

/** All that a message is compared with when these are the skills. */
export function textsOf(skills: readonly Findable[]): string[] {
  const own = skills.map(sentencesOf).flatMap((s) => (s.to === '' ? [] : [s.to, ...s.against]));
  return own.length === 0 ? [] : [...new Set([...EVERYDAY, ...own])];
}

/** So many everyday sentences are held against a message, those that are nearest to it. */
const NEAREST = 3;

/** How near the message is to each skill, and to everyday talk; null when nobody can tell in time. */
export async function nearness(
  o: { similar: Similar | null; clock: Clock; failed: (e: unknown) => void },
  said: string,
  skills: readonly Findable[],
): Promise<Near | null> {
  if (o.similar === null) return null;
  const texts = textsOf(skills);
  if (texts.length === 0) return null;
  const stop = new AbortController();
  let near: readonly (number | null)[] | null;
  try {
    const asked = Promise.try(() => o.similar?.near(said, texts, stop.signal) ?? null);
    near = await withDeadline(o.clock, SIMILAR_MS, asked, () => new Late());
  } catch (e) {
    if (!(e instanceof Late)) o.failed(e);
    return null;
  } finally {
    stop.abort();
  }
  if (near === null || near.length !== texts.length || !near.every((n) => n === null || Number.isFinite(n)))
    return null;
  const numbers = near;
  const by = new Map(texts.map((t, i) => [t, numbers[i] ?? null]));
  const known = (all: readonly string[]): number[] => all.flatMap((t) => by.get(t) ?? []);
  const everyday = known(EVERYDAY).sort((a, b) => b - a);
  // Until these are there, nobody can say how much is enough.
  if (everyday.length < EVERYDAY.length / 2) return null;
  return {
    everyday: everyday.slice(0, NEAREST).reduce((sum, n) => sum + n, 0) / NEAREST,
    skills: skills.map(sentencesOf).map((s) => {
      const [to] = known([s.to]);
      const against = known(s.against);
      // Half of what a skill says could be the half that it is not for.
      return to === undefined || against.length < s.against.length
        ? null
        : { to, against: Math.max(0, ...against) };
    }),
  };
}
class Late extends Error {}
