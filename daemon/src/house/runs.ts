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
  return thingsIn(words).some((thing) => !SAFE.has(thing.at(-1) ?? ''));
}

/** Each thing that is named, without the place where it stands: "the lamp in the garage" is a lamp. */
function thingsIn(words: readonly string[]): string[][] {
  const things: string[][] = [[]];
  for (const w of words) {
    if (AND.has(w)) things.push([]);
    else things.at(-1)?.push(w);
  }
  return things.map((thing) => {
    const place = thing.findIndex((w) => AT.has(w));
    return place > 0 ? thing.slice(0, place) : thing;
  });
}

/** What the owner may call a thing of a kind, beside what is harmless whatever it hangs on. */
const NAMED: Partial<Record<Kind, readonly string[]>> = en.runs.named;
export type Moved = 'harmless' | 'heats' | 'unclear';
/**
 * What the words of the owner say of a thing whose kind only a bot has said. A door, a garage or a lock is `unclear`, as is
 * all that is not known to be harmless: whatever the bot calls it, nothing of it is moved then. One such thing among
 * several is enough.
 */
export function movedBy(kind: Kind, runs: string): Moved {
  const own = NAMED[kind] ?? [];
  const each = thingsIn(wordsOf(runs)).map((thing): Moved => {
    const name = ` ${thing.join(' ')}`;
    if (own.some((n) => name.endsWith(` ${n}`))) return 'harmless';
    if (thing.some((w) => HEATS.has(w))) return 'heats';
    return SAFE.has(thing.at(-1) ?? '') ? 'harmless' : 'unclear';
  });
  if (each.includes('unclear')) return 'unclear';
  return each.includes('heats') ? 'heats' : 'harmless';
}

const MOVES = new Set(en.runs.moves);
const SMALL = new Set([...en.articles, ...en.one]);
const bare = (words: readonly string[]): string[] => words.slice(SMALL.has(words[0] ?? '') ? 1 : 0);
/**
 * Whether the owner says in one whole sentence of their own that the thing with this name moves this: "Hall switch switches
 * a lamp". A word that a bot picks out of another sentence ("it is no lamp, it opens the garage") says nothing.
 */
export function saysWhatItMoves(own: string, name: string, runs: string): boolean {
  const [thing, what] = [bare(wordsOf(name)), bare(wordsOf(runs)).join(' ')];
  if (thing.length === 0 || what === '') return false;
  return (own.match(/[^.!?;\n]+[.!?;\n]?/g) ?? []).some((sentence) => {
    if (sentence.endsWith('?')) return false;
    const words = bare(wordsOf(sentence.replace(/[.!;\n]$/, '')));
    const rest = words.slice(thing.length);
    const isOfIt = thing.every((w, i) => words[i] === w) && MOVES.has(rest[0] ?? '');
    return isOfIt && bare(rest.slice(1)).join(' ') === what;
  });
}
