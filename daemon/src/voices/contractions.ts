import { plain } from './normalise.ts';

const TO_BE =
  '(?:i am|you are|we are|they are|he is|she is|it is|that is|there is|what is|who is|here is|where is)';
/** Full forms that English has a short one for. At the end of a clause, as in "that is what it is", there is none. */
const FULL = new RegExp(
  [
    '(?:do|does|did|is|are|was|were|has|have|had|would|could|should|wo|must) not',
    'cannot|can not|will not',
    `${TO_BE}(?! not\\b)`,
    '(?:i|you|we|they|he|she|it|that|there) (?:will|would|have|had)(?= [\\p{L}])',
    'let us',
  ]
    .map((f) => `\\b(?:${f})\\b(?!\\s*(?:[.,;:!?)]|$))`)
    .join('|'),
  'gu',
);
const SHORT =
  /\b(?:[\p{L}]+n't|(?:i|you|we|they|he|she|it|that|there|what|who|here|where|how)'(?:m|re|s|ll|ve|d)|let's|won't|can't|gonna|wanna|gotta)\b/gu;
/** "I have a key" has no short form that anybody writes, "I have sent it" does. */
const OWNS = /^(?:i|you|we|they|he|she|it|that|there) (?:have|had)$/u;
const DONE =
  /^ (?:been|got|had|done|sent|made|seen|gone|taken|paid|put|set|left|found|told|said|\p{L}+ed)\b/u;

export interface Found {
  text: string;
  at: number;
}
const all = (re: RegExp, text: string): Found[] =>
  [...text.matchAll(re)].map((m) => ({ text: m[0], at: m.index }));

/** Of English alone, in normal text. */
export const fullForms = (normal: string): Found[] =>
  all(FULL, normal).filter((f) => !OWNS.test(f.text) || DONE.test(normal.slice(f.at + f.text.length)));
export const shortForms = (normal: string): Found[] => all(SHORT, normal);
export const contracts = (text: string): number => shortForms(plain(text)).length;
