import en from '../../../../shared/grammar/media.en.json' with { type: 'json' };
import { asWords } from '../grammar.ts';

// What the owner has saved by a name of its own (a playlist, a station), and the words with which they ask for it.

/** Without the words around a name: "my dinner playlist" is about what is called "Dinner". */
function coreOf(text: string): string {
  let words = asWords(text).split(' ');
  const isAround = (w: string | undefined): boolean => w !== undefined && en.around.includes(w);
  while (words.length > 1 && isAround(words[0])) words = words.slice(1);
  while (words.length > 1 && isAround(words.at(-1))) words = words.slice(0, -1);
  return words.join(' ');
}

/**
 * Which of these is meant: the one that is called so, else the only one in whose name the words stand. Where two are
 * called the same, the first one, as nobody could tell them apart by a name.
 */
export function savedAs(said: string, titles: readonly string[]): number | 'none' | 'several' {
  const wanted = coreOf(said);
  if (wanted === '') return 'none';
  const all = titles.map(coreOf);
  const same = all.indexOf(wanted);
  if (same >= 0) return same;
  const within = all.flatMap((title, i) => (` ${title} `.includes(` ${wanted} `) ? [i] : []));
  const [first] = within;
  if (first === undefined) return 'none';
  return new Set(within.map((i) => all[i])).size === 1 ? first : 'several';
}
