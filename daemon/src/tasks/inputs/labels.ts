import { wordsOnly } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import { type Amount, COUNT, COUNTS, amountsIn } from '../teach/checks.ts';
import { meant } from '../teach/words.ts';

type Field = Pick<TaskInput, 'name' | 'type'>;

/** Match numeric input names word by word. Keep the original text for amounts and for the writer. */
export function labelOf(input: Field): RegExp {
  if (input.type !== 'money' && input.type !== 'number') return new RegExp(RegExp.escape(input.name), 'iu');
  const words = wordsOnly(input.name).split(' ');
  const form = words.map((word) => RegExp.escape(word)).join(String.raw`[^\p{L}\p{N}\p{M}]+`);
  return new RegExp(String.raw`(?<![\p{L}\p{N}\p{M}])${form}(?![\p{L}\p{N}\p{M}])`, 'giu');
}

export const prefixOf = (input: Field): RegExp =>
  new RegExp(String.raw`(${labelOf(input).source}\s*)[:–—-](\s*)`, 'giu');

const CLAUSE_END = /[;!?？\r\n]|[.,](?!\d)|\b(?:and|und)\b/iu;
const MODIFIER = /\b(?:for|per|with|für|pro|mit)\s+/iu;
const GROUP = /(?:(?:all|both)(?:\s+of)?|each\s+of|alle|allen)\s+/iu;
const DETERMINER = /(?:the|these|those|my|our|your|his|her|their|die|den)\s+/iu;
const COUNT_MODIFIER = new RegExp(
  String.raw`^\s*${MODIFIER.source}(?:${GROUP.source})?(?:${DETERMINER.source})?$`,
  'iu',
);

/** A preposition can introduce several objects ("for two nights and both passengers"). */
export function qualifiesAmount(words: string): boolean {
  return MODIFIER.test(words) && !/[:;.!?？\r\n]/u.test(words);
}

/** "3 passengers" names what is counted. "220 including taxes" describes the amount. */
export function countNoun(after: string): boolean {
  return COUNTS.test(after) && !/^[ -](?:including|excluding|without|plus|minus|before|after)(?!\p{L})/iu.test(after);
}

/** "For all 3 flights" qualifies a price. "For the flight budget 900 EUR" gives another price. */
export function modifierCount(before: string, amount: Amount, after: string): boolean {
  return !amount.currency && COUNT_MODIFIER.test(before) && countNoun(after);
}

/** A comma before a trailing subject belongs to the price unless another value follows. */
function afterAmount(words: string): string {
  const end = CLAUSE_END.exec(words);
  if (!end) return words;
  const first = words.slice(0, end.index);
  if (end[0] !== ',') return first;
  const tail = words
    .slice(end.index + 1)
    .trimStart()
    .split(CLAUSE_END, 1)[0]!;
  if (MODIFIER.exec(tail)?.index !== 0) return first;
  for (const amount of amountsIn(tail)) {
    if (!modifierCount(tail.slice(0, amount.start), amount, tail.slice(amount.end))) return first;
  }
  return `${first} ${tail}`;
}

/** A contrast ends an exclusion. Keep the positive subject on either side of it. */
function subjectPhrase(clause: string): string {
  const modifier = /\b(?:excluding|including|without|except|minus|not|neither|ohne|nicht)\b/iu;
  return clause
    .split(/[—–]|\s-\s|\b(?:but|sondern)\b/iu)
    .map((part) => part.split(modifier, 1)[0])
    .join(' ');
}

/** A lone trailing label can apply to a whole list. Two distinct labels give separate answers. */
export function anotherField(fields: readonly Field[], before: string, between: string, after: string) {
  const prefix = before.trimEnd().split(CLAUSE_END).at(-1) ?? '';
  const first = fields.find((field) => labelOf(field).test(prefix));
  const second = fields.find((field) => labelOf(field).test(between));
  if (second) return second !== first;
  if (!first) return false;
  // A change of unit already starts a separate answer. A noun of another type after
  // the second amount ("220 EUR for 2 passengers") only qualifies that amount.
  const suffix = subjectPhrase(afterAmount(after));
  return fields.some((field) => field !== first && field.type === first.type && labelOf(field).test(suffix));
}

/** Only a correction about the same subject can continue an empty field. */
export function startsField(words: string, previous: Field | undefined, fields: readonly Field[]): boolean {
  const heading = /^(\p{L}(?:[\p{L}\p{M}\p{Zs}\t'’-]|\([^()\r\n]*\))*)(?:[:–—]|[ \t]-)/u.exec(words);
  if (!heading?.[1]) return false;
  const title = heading[1];
  const name = title.replaceAll(/\([^()]*\)/gu, '').trim();
  if (!previous || !/^(?:correction|actually|update|korrektur)$/iu.test(name)) return true;
  // Use the first distinctive subject, whether in the heading, before the price or after it.
  // A shared word like "budget" says nothing about which field owns the correction.
  // Before the value a comma or conjunction can still introduce the positive subject.
  // After the value, keep a separately supplied answer out of the correction.
  const sentence = words.split(/[;!?？\r\n]|\.(?!\d)/u, 1)[0]!;
  const amount = amountsIn(sentence)[0];
  const end = amount?.end ?? 0;
  const clause = sentence.slice(0, end) + afterAmount(sentence.slice(end));
  const names = fields
    .filter((field) => !amount?.currency || field.type === 'money')
    .map((field) => ({ field, words: meant(field.name) }));
  for (const word of meant(subjectPhrase(clause))) {
    const matches = names.filter((n) => n.words.has(word));
    if (matches.length === 1) return matches[0]!.field !== previous;
  }
  return false;
}

export const COUNT_BEFORE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:\d+|${[...COUNT.keys()].join('|')})[\p{Zs}\t-]+$`,
  'iu',
);

/** Mark clause breaks and blank field separators without moving amounts or disturbing clock times. */
export function numericText(words: string, fields: readonly Field[]) {
  const counts = new Set<number>();
  const prefixes = new Set<number>();
  const afterPrefix = new Map<number, Field>();
  let text = words;
  for (const field of fields) {
    if (field.type !== 'number' && field.type !== 'money') continue;
    text = text.replace(prefixOf(field), (prefix: string, label: string, gap: string, at: number) => {
      // In "two passengers — 180 EUR" the noun finishes the count. It cannot introduce the price.
      if (field.type === 'number' && COUNT_BEFORE.test(words.slice(0, at))) return label + ';' + gap;
      prefixes.add(at);
      afterPrefix.set(at + prefix.length, field);
      if (field.type === 'number') counts.add(at + prefix.length);
      return label + ' ' + gap;
    });
  }
  return { text, counts, prefixes, afterPrefix };
}
