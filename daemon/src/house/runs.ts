import en from '../../../shared/grammar/house.en.json' with { type: 'json' };
import { wordsOf } from './grammar.ts';
import type { Kind } from './model.ts';

const [SAFE, HEATS, AND, AT] = [en.runs.safe, en.runs.heats, en.runs.and, en.runs.at].map(
  (l) => new Set(l),
) as [Set<string>, Set<string>, Set<string>, Set<string>];
/** What has nothing behind it but what the owner says. */
const CARRIES: ReadonlySet<Kind> = new Set<Kind>(['plug', 'switch']);
/** A relay in the wall can say that it is one of these, whatever hangs on it. */
const MAY_BE_A_RELAY: ReadonlySet<Kind> = new Set<Kind>(['light', 'fan']);

/**
 * Whether what the owner says a plug runs needs a signature to go on (R-476): what heats, cooks, irons or pumps, a
 * medical device, and all that is not known to be harmless. Each thing that he names has to be harmless by itself. Of a
 * lamp or a fan only the words that surely mean heat count: what else he says of it is no doubt about it.
 */
export function needsSignature(kind: Kind, runs: string): boolean {
  const words = wordsOf(runs).filter((w) => w !== '?');
  const heats = words.some((w) => HEATS.has(w));
  if (MAY_BE_A_RELAY.has(kind)) return heats;
  if (!CARRIES.has(kind) || words.length === 0) return false;
  if (heats) return true;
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
