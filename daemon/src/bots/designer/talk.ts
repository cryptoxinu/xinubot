import type { Reader } from '../../engine/rows.ts';
import { FIELDS, type Field, type SaidWords, interviewsIn, requireTold } from './interview.ts';
import { inLine } from './words.ts';

const NAMES: Record<Field, string> = {
  outcome: 'What it is for',
  space: 'Where it works',
  people: 'Whom it writes to',
  tools: 'What it uses',
  never: 'What it must never do',
  unasked: 'What it does unasked',
};
/** On one line, and without our marks around the words of the owner. */
const plain = (text: string): string => inLine(text).replace(/[“”]/gu, '"');

function lineOf({ words, value, hasNo, question }: SaidWords): string {
  const said = question === undefined ? 'you said' : 'you answered';
  return [
    `${said}${hasNo === true ? ', with a no in it' : ''}: “${plain(words)}”`,
    ...(question === undefined ? [] : [` to “${plain(question)}”`]),
    ...(value === undefined ? [] : [`. The bot takes it as: ${plain(value)}`]),
  ].join('');
}

/**
 * What the card of a new bot says of the talk that led to it: each field with where it comes from (rule 36). Code writes
 * it out of the interview, so that the owner sees a wrong guess before they sign, whatever the model tells of it.
 * `isDraft`: a bot wrote the file here, so where it names no interview the card says that some are open.
 */
export function talkOf(
  r: Reader,
  o: { threadId: string; now: number; interview?: string; isDraft: boolean },
): string[] {
  if (o.interview === undefined) {
    const open = interviewsIn(r, o).filter((k) => k.laidAside !== true).length;
    return !o.isDraft || open === 0
      ? []
      : [
          `Not known: this draft does not say which of the bots that you talk about here it is (${open} not made yet)`,
        ];
  }
  const { said, defaults } = requireTold(r, o.interview, o);
  return FIELDS.map((f) => {
    const words = said[f];
    const guess = defaults[f];
    const line =
      words !== undefined
        ? lineOf(words)
        : guess !== undefined
          ? `assumed, you have not said it: ${plain(guess)}`
          : 'open, you have not said it';
    return `${NAMES[f]}: ${line}`;
  });
}
