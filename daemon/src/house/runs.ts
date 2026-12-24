import en from '../../../shared/grammar/house.en.json' with { type: 'json' };
import { wordsOf } from './grammar.ts';
import type { Kind } from './model.ts';

const [SAFE, HEATS, AND, AT] = [en.runs.safe, en.runs.heats, en.runs.and, en.runs.at].map(
  (l) => new Set(l),
) as [Set<string>, Set<string>, Set<string>, Set<string>];
/** What has nothing behind it but what the owner says. */
const CARRIES: ReadonlySet<Kind> = new Set<Kind>(['plug', 'switch']);

/**
 * Whether what the owner says a plug runs needs a signature to go on (R-476): what heats, cooks, irons or pumps, a
 * medical device, and all that is not known to be harmless. Each thing that he names has to be harmless by itself.
 */
export function needsSignature(kind: Kind, runs: string): boolean {
  const words = wordsOf(runs).filter((w) => w !== '?');
  if (!CARRIES.has(kind) || words.length === 0) return false;
  if (words.some((w) => HEATS.has(w))) return true;
  const things: string[][] = [[]];
  for (const w of words) {
    if (AND.has(w)) things.push([]);
    else things.at(-1)?.push(w);
  }
  return things.some((thing) => {
    const place = thing.findIndex((w) => AT.has(w));
    return !SAFE.has((place > 0 ? thing.slice(0, place) : thing).at(-1) ?? '');
  });
}
