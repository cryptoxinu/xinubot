import en from '../../../shared/grammar/en.json' with { type: 'json' };
import halves from '../../../shared/grammar/halves.json' with { type: 'json' };
import names from '../../../shared/grammar/names.json' with { type: 'json' };

/** The English tables, one for this reader and for the one in Swift (R-497). */
export const EN = en;
export const HALVES = halves.en;
export const NAMES = names;

/** One word of a sentence, or a sign that is no plain punctuation, and where it stands. */
export interface Token {
  word: string;
  from: number;
  to: number;
}

// A word keeps what stands inside it: "5:30", "it's", "a.m". Any other sign is a token, so that nothing is passed over.
const TOKEN = /[\p{L}\p{N}]+(?:['’.:][\p{L}\p{N}]+)*|[^\s\p{L}\p{N},.!?;:"“”()'’…]/gu;

export const tokensOf = (text: string): Token[] =>
  [...text.matchAll(TOKEN)].map((m) => ({
    word: m[0].toLowerCase().replaceAll('’', "'"),
    from: m.index,
    to: m.index + m[0].length,
  }));

const split = new Map<string, readonly string[]>();
/** A phrase of a table as the words it is made of. */
export function wordsIn(phrase: string): readonly string[] {
  const known = split.get(phrase);
  if (known !== undefined) return known;
  const words = tokensOf(phrase).map((t) => t.word);
  split.set(phrase, words);
  return words;
}

/** Where the phrase ends that begins at `i`, or null. */
export function phraseAt(all: readonly Token[], i: number, end: number, phrase: string): number | null {
  const words = wordsIn(phrase);
  if (i + words.length > end) return null;
  return words.every((w, n) => all[i + n]?.word === w) ? i + words.length : null;
}
/** Every place at which one of these phrases can end, the longest first. */
export function endsOf(all: readonly Token[], i: number, end: number, phrases: readonly string[]): number[] {
  const ends = new Set<number>();
  for (const p of phrases) {
    const to = phraseAt(all, i, end, p);
    if (to !== null) ends.add(to);
  }
  return [...ends].sort((a, b) => b - a);
}
export const longestOf = (
  all: readonly Token[],
  i: number,
  end: number,
  phrases: readonly string[],
): number | null => endsOf(all, i, end, phrases)[0] ?? null;

/** Whether one of these phrases stands anywhere in it. */
export const holds = (all: readonly Token[], phrases: readonly string[]): boolean =>
  all.some((_, i) => endsOf(all, i, all.length, phrases).length > 0);

/** A word that says which half of the day a bare hour is in. With one of each nothing is said. */
export function halfWord(all: readonly Token[]): 'am' | 'pm' | null {
  const [am, pm] = [holds(all, HALVES.morning), holds(all, HALVES.evening)];
  return am === pm ? null : am ? 'am' : 'pm';
}
