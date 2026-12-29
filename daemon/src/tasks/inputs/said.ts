import { FORWARDED } from '../../memory/pass/own-words.ts';
import { meant } from '../teach/words.ts';
import { labelOf } from './labels.ts';
import type { TaskInput } from '../schema/types.ts';
export const ownWords = (input: TaskInput, all: readonly TaskInput[]): string[] =>
  [...meant(input.name)].filter((w) => !all.some((i) => i !== input && meant(i.name).has(w)));
export function namedBudgets(words: string, budgets: readonly TaskInput[]): TaskInput[] {
  const heard = meant(words);
  return budgets.filter((i) => labelOf(i).test(words) || ownWords(i, budgets).some((w) => heard.has(w)));
}
/** A single price is evidence only for the field named with it, or the only field still missing. */
export function priceFor(
  words: string,
  budgets: readonly TaskInput[],
  name: string,
  missing: readonly string[],
): boolean {
  const named = namedBudgets(words, budgets);
  return named.length === 0
    ? missing.length === 1 && missing[0] === name
    : named.length === 1 && named[0]?.name === name;
}
const straight = (words: string): string => words.replaceAll('’', "'");
const OF_OTHERS = /^[ \t]*.{0,80}\b(?:wrote|writes|said|says):[ \t]*$/imu;
/** The owner's own words in an answer: nothing that is quoted, and nothing from where the words of somebody else begin. */
export function ownPart(answer: string): string {
  const others = [FORWARDED, OF_OTHERS].map((form) => form.exec(answer)?.index ?? answer.length);
  return (
    answer
      .slice(0, Math.min(...others))
      // A short quote can give a complete price. Keep the words on both sides and leave apostrophes alone.
      .replace(/"[^"]*"|[“„][^”„“]*[”“]|«[^»]*»|‘[^’]*’|(?<![\p{L}\p{N}])'.*?'(?![\p{L}\p{N}])/gu, ' ')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('>'))
      .join('\n')
  );
}

/**
 * "Hotel 180 EUR, flight 320 EUR": the words that settle each budget, where every price stands beside the own word of
 * another one. Null: one of them could be meant for two.
 */
export function pairedPrices(
  answer: string,
  budgets: readonly TaskInput[],
  isAbout: (input: TaskInput, words: string) => boolean,
  prices: (words: string) => ReadonlySet<number>,
): Map<string, string> | null {
  const pairs = new Map<string, string>();
  for (const part of answer.split(/,(?!\d)|;|\n|[.!](?=\s|$)|\s(?:and|plus|&)\s/iu)) {
    const { size } = prices(part);
    const [input, ...more] = budgets.filter((i) => isAbout(i, part));
    // A budget that is named without a price can be the one that the next price is for.
    if (size === 0 && input === undefined) continue;
    if (size !== 1 || input === undefined || more.length > 0 || pairs.has(input.name)) return null;
    pairs.set(input.name, part.trim());
  }
  return pairs.size > 1 ? pairs : null;
}

const REFUSES = /(?<!\b(?:why|if) )\b(?:not|never|except|anything but|instead of|rather than)\b/iu;
const REFUSED_BEFORE = /n't\b|\b(?:is|are|do|does|will|would|can) ?not\b/iu;
/** What is left of an answer about a day, a place or a person without what it refuses: "not January 12". */
export const withoutRefused = (words: string): string =>
  words
    .split(/((?:[.!?;](?=\s|$)|,|\n|(?<!\banything)\s(?=but\b))\s*)/iu)
    .map((part, n) => {
      if (n % 2 === 1) return part;
      const from = REFUSED_BEFORE.test(straight(part)) ? 0 : (REFUSES.exec(part)?.index ?? part.length);
      return part.slice(0, from);
    })
    .join('');

const NOTHING_TO_SAY =
  /\b(?:skip|leave (?:it|that|them) (?:out|open)|(?:don't|do not) (?:know|care|mind|ask)|no idea|(?:doesn't|does not) matter|no (?:budget|limit|preference)|whatever|any(?:thing|one|where)?|never ?mind|none|go ahead|go on|without)\b|^\s*no\b/iu;
/** The owner has said that they do not want to say it. */
export const isWaved = (answer: string): boolean => NOTHING_TO_SAY.test(straight(answer));
