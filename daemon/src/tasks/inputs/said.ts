import type { Day } from '../../memory/dates.ts';
import { FORWARDED } from '../../memory/pass/own-words.ts';
import type { TaskInput } from '../schema/types.ts';
import { amountsIn } from '../teach/checks.ts';
import { pricesIn } from './values.ts';

/*
 * What an answer may only tell of, and not ask for: what something was, what somebody else offers, what is too little, and
 * what is refused. Code settles no question with it. Of a price in the owner's own words the model says what it is.
 */

const PAST =
  "\\b(?:last (?:time|year|month|week|summer|winter|spring|autumn)|used to|back then|in the past|paid|spent|charged)\\b|(?:\\bnot|n't)(?: be)? (?:enough|sufficient)\\b|\\btoo (?:much|little|low|high|expensive|cheap)\\b";
const TOLD = new RegExp(
  '(?<!\\b(?:can|may|might|could|should|must|would|will|to) )\\bcosts?\\b|\\b(?:was|were)\\b(?! (?:thinking|hoping|planning|going))' +
    '|\\b(?:our|their|his|her|the best|the lowest) (?:(?:best|lowest|usual|normal|regular) )?(?:rate|offer|quote|price|fare)s?\\b',
  'iu',
);
const ONLY_PAST = new RegExp(PAST, 'iu');
/** "It costs at most 200 EUR for me": still what the owner wants. */
const WANTED = /\b(?:budget|max(?:imum)?|at most|up to|no more than|limit|cap|now|this time)\b/iu;
const straight = (words: string): string => words.replaceAll('’', "'");
function isTold(words: string): boolean {
  const clause = straight(words);
  if (ONLY_PAST.test(clause)) return !/\b(?:now|this time)\b/iu.test(clause);
  return TOLD.test(clause) && !WANTED.test(clause);
}

const OF_OTHERS = /^[ \t]*.{0,80}\b(?:wrote|writes|said|says):[ \t]*$/imu;
/** Where the words of somebody else begin in an answer, or its end. */
const othersFrom = (answer: string): number =>
  Math.min(...[FORWARDED, OF_OTHERS].map((form) => form.exec(answer)?.index ?? answer.length));

const blank = (text: string, start: number, end: number): string =>
  text.slice(0, start) + ' '.repeat(end - start) + text.slice(end);
function withoutFigures(clause: string): string {
  const figures = [...clause.matchAll(/\d+(?:[.,]\d+)*/gu)].filter((m) => m[0].length > 2);
  const spans = [
    ...amountsIn(clause).filter((a) => a.currency !== undefined),
    ...figures.map((m) => ({ start: m.index, end: m.index + m[0].length })),
  ];
  return spans.reduce((text, { start, end }) => blank(text, start, end), clause);
}
/** What the owner wrote themself, without what they quote or pass on. */
export const ownPart = (answer: string): string =>
  answer
    .slice(0, othersFrom(answer))
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n');
/** What the owner wrote, with spaces for each price that it only tells of. Every other word stays in its place. */
export function withoutTold(answer: string, today: Day): string {
  // Once a sentence tells of a price, the next one in it does too: "the flight was 220 EUR, the hotel 180".
  let tells = false;
  return answer
    .split(/((?:[.!?;](?=\s|$)|,(?!\d)|\n|\s(?=but\b))\s*)/iu)
    .map((part, n, all) => {
      if (n % 2 === 1) {
        if (!/^[,\s]*$/u.test(part) || part.includes('\n')) tells = false;
        return part;
      }
      // A question answers nothing already.
      if (all[n + 1]?.startsWith('?') || pricesIn(part, today, false).size === 0) return part;
      tells = isTold(part) || (tells && !WANTED.test(part));
      return tells ? withoutFigures(part) : part;
    })
    .join('');
}

/** With one of these a price beside a name may be refused, or be for both. */
const UNSURE = /(?<!\p{L})(?:or|nor|not|no|never|instead|rather|each|both|or less)(?!\p{L})|n't(?!\p{L})/iu;
/**
 * "Hotel 180 EUR, flight 320 EUR": the words that settle each budget, where every price stands beside the own word of
 * another one. Null: one of them could be meant for two. Where it is not sure, the model has to say it.
 */
export function pairedPrices(
  answer: string,
  budgets: readonly TaskInput[],
  isAbout: (input: TaskInput, words: string) => boolean,
  prices: (words: string) => ReadonlySet<number>,
): { pairs: ReadonlyMap<string, string>; isSure: boolean } | null {
  if (/[?？]/u.test(answer)) return null;
  const pairs = new Map<string, string>();
  for (const part of answer.split(/,(?!\d)|;|\n|[.!](?=\s|$)|\s(?:and|plus|&)\s/iu)) {
    const { size } = prices(part);
    const [input, ...more] = budgets.filter((i) => isAbout(i, part));
    // A budget that is named without a price can be the one that the next price is for.
    if (size === 0 && input === undefined) continue;
    if (size !== 1 || input === undefined || more.length > 0 || pairs.has(input.name)) return null;
    pairs.set(input.name, part.trim());
  }
  return pairs.size > 1 ? { pairs, isSure: !UNSURE.test(straight(answer)) } : null;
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

const YES =
  /^[^\p{L}\p{N}]*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|right|correct|exactly|indeed|it is|that(?:'s| is) (?:it|right|correct|my budget))(?:[\s,.!]+(?:please|sure|it is|that(?:'s| is) (?:it|right|correct|my budget)|correct|right|exactly|thanks|thank you))*[^\p{L}\p{N}?]*$/iu;
/** The owner says yes to the one thing that they were asked, and nothing beside it. */
export const isYes = (answer: string): boolean => YES.test(straight(answer));

const NOTHING_TO_SAY =
  /\b(?:skip|leave (?:it|that|them) (?:out|open)|(?:don't|do not) (?:know|care|mind|ask)|no idea|(?:doesn't|does not) matter|no (?:budget|limit|preference)|whatever|any(?:thing|one|where)?|never ?mind|none|go ahead|go on|without)\b|^\s*no\b/iu;
/** The owner has said that they do not want to say it. */
export const isWaved = (answer: string): boolean => NOTHING_TO_SAY.test(straight(answer));
