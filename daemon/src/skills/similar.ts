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
   * For each text a number from 0 to 1: how near it is, seen from the middle of `talk`. All sentences of one person have
   * much in common, and from there only the rest counts. What is near enough is fitted to the model that ships (`WEIGHTS`
   * in `find.ts`). Null for a text that it does not know yet, and in the place of all when it cannot tell now.
   */
  near(
    said: string,
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly (number | null)[] | null>;
  /**
   * All sentences by which a skill can be found, so that nothing of a skill is made at a question. What is not among them
   * any more is forgotten. `talk`: those of them that ask for nothing in particular. `soon`: one was just saved, and they
   * are made now instead of when the model wakes next.
   */
  know(texts: readonly string[], o: { soon: boolean; talk: readonly string[] }): void;
}
declare module '../host.ts' {
  interface PortMap {
    similar: Similar;
  }
}

/** A message of the owner waits no longer than this for a hint. */
export const SIMILAR_MS = 50;

/**
 * Each sentence of what a skill is for, and of what it is not for. Of one that a stranger wrote only the owner's own line
 * counts: its author chose its name, and could choose one that is near to everything.
 */
function sentencesOf({ name, about, ownersLine }: Findable): { to: string[]; against: string[] } {
  const clean = (all: readonly string[]): string[] =>
    all.map((x) => x.trim().replace(/\.$/, '')).filter((x) => x !== '');
  if (ownersLine !== undefined) return { to: clean([ownersLine]), against: [] };
  return {
    to: clean([about.title || name.replaceAll('-', ' '), about.description, ...about.when]),
    against: clean(about.notFor),
  };
}
const wholeOf = (sentences: readonly string[]): string => sentences.join('. ');

/** All that a message is compared with when these are the skills. */
export function textsOf(skills: readonly Findable[]): string[] {
  const own = skills
    .map(sentencesOf)
    .flatMap((s) => (s.to.length === 0 ? [] : [wholeOf(s.to), ...s.to, ...s.against]));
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
      const [whole] = known([wholeOf(s.to)]);
      const [to, against] = [known(s.to), known(s.against)];
      // Half of what a skill says could be the half that it is not for.
      if (whole === undefined || to.length < s.to.length || against.length < s.against.length) return null;
      // As a whole it says best what it is; one sentence of it can be what the owner says.
      return { to: (whole + Math.max(...to)) / 2, against: Math.max(0, ...against) };
    }),
  };
}
class Late extends Error {}
