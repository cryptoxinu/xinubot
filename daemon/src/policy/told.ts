import { FILLER } from '../bots/delegation/common-words.ts';
import { plainWords } from '../browser/write-words.ts';
import { readRun } from '../engine/rows.ts';
import { theirMessages } from '../memory/pass/own-messages.ts';
import type { Case } from './case.ts';

/** Longer than this is no search. */
const MOST = 128;
const MOST_WORDS = 16;
const MOST_MESSAGES = 1000;
const DAY =
  /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./-]\d{1,2}[./-](?:\d{2}|\d{4})|\d{4}-\d{2}|\d{1,2}:\d{2}(?:\s?[ap]m)?)$/i;
/** Numbers, days and months. */
const COUNTS: ReadonlySet<string> = new Set(FILLER);

/**
 * What the owner wrote or said themself in the talk that began this task and in its own, the newest last. The second look
 * gives these words to a model, so what was said there for another one that never answered is none of them (R-736). The
 * words of this very task are, whoever does it (R-591).
 */
export function ownTexts(c: Case): string[] {
  const threads = new Set([readRun(c.t, c.run.rootId).threadId, c.run.threadId]);
  const work = [c.run.id, c.run.rootId];
  return [...threads]
    .flatMap((talk) => theirMessages(c.t, { talk }, { most: MOST_MESSAGES, work }))
    .map((m) => m.text);
}
export const ownText = (c: Case): string => ownTexts(c).join('\n');

/**
 * Whether a text for a search comes from the owner or tells nothing of them (R-540): a day or a number, words that the
 * owner used here, or what stood in a public result of this task. A mail address, a telephone number or a long number is
 * never such a text. Any other is judged like every text that goes out: what they ordered answers it.
 */
export function isTold(c: Case, typed: { text: string; fromResults?: true }): boolean {
  const text = typed.text.trim();
  if (text === '' || DAY.test(text)) return true;
  if (text.length > MOST || text.includes('@') || /\d(?:[\s().+/-]*\d){6}/.test(text)) return false;
  const words = plainWords(text);
  if (words === null || words.length > MOST_WORDS) return false;
  // Three letters are an airport or a currency.
  if (typed.fromResults === true || /^[A-Z]{3}$/.test(text)) return true;
  const own = new Set(plainWords(ownText(c)) ?? []);
  return words.every((w) => isCount(w) || COUNTS.has(w) || own.has(w) || stems(w).some((s) => own.has(s)));
}
/** How many, how much, or a year. A longer number that is not round could be anybody's. */
const isCount = (w: string): boolean => /^(?:\d{1,3}0{0,3}|(?:19|20)\d\d)$/.test(w);
/** "flights" for "flight" and the other way round. */
const stems = (w: string): string[] =>
  w.length < 4 ? [] : [`${w}s`, `${w}es`, w.replace(/(?:es|s)$/, ''), w.replace(/s$/, '')];
