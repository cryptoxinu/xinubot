import { isStop } from '../memory/retrieve/stems.ts';

/** Scripts that put no space between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
/** From here on a word also counts as the beginning of a longer one, and from there on as its end: "Mietvertrag". */
const BEGINS = 4;
const ENDS = 6;

/** Small letters without accents; "LeaseAgreement_v2" is three words and a number. */
export const tokensOf = (text: string): string[] =>
  text
    .replaceAll(/(\p{Ll})(?=\p{Lu})/gu, '$1 ')
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replaceAll(/(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, '$& ')
    .match(/\p{L}+|\p{N}+/gu) ?? [];

/** The words of a question that say something; all of them when none does. */
export function sayingOf(text: string): string[] {
  const all = [...new Set(tokensOf(text))];
  const some = all.filter((w) => !isStop(w));
  return some.length === 0 ? all : some;
}

/** Whether a word of a name is the one that was asked for, in the singular or the plural, or as a part of a compound. */
export function isWord(asked: string, there: string): boolean {
  if (asked === there) return true;
  if (/^\p{N}/u.test(asked) || /^\p{N}/u.test(there)) return Number(asked) === Number(there);
  if (UNSPACED.test(asked)) return there.includes(asked);
  if (asked.length >= BEGINS && there.startsWith(asked)) return true;
  if (asked.length >= ENDS && there.endsWith(asked)) return true;
  return there.length >= BEGINS && asked.startsWith(there) && asked.length - there.length <= 2;
}

/** How many of the words asked for stand in the name. A word of the question may be two of a name, as "v2" is. */
export function wordsIn(asked: readonly string[], name: string): { all: boolean; some: boolean } {
  const there = tokensOf(name);
  const found = asked.filter((w) => tokensOf(w).every((part) => there.some((t) => isWord(part, t))));
  return { all: asked.length > 0 && found.length === asked.length, some: found.length > 0 };
}
/** The words one after the other, as they were said. */
export function holdsPhrase(phrase: string, name: string): boolean {
  const [asked, there] = [tokensOf(phrase), tokensOf(name)];
  if (asked.length === 0) return false;
  return there.some((_, i) => asked.every((w, n) => there[i + n] === w));
}
/** Two requests that mean the same thing hold a word of each other; numbers alone say nothing. */
export const overlap = (a: readonly string[], b: readonly string[]): boolean =>
  a.some((x) => !/^\p{N}+$/u.test(x) && b.some((y) => isWord(x, y) || isWord(y, x)));
