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

const TO_SHORT: Readonly<Record<string, string>> = {
  ...{ am: "'m", are: "'re", is: "'s", will: "'ll", would: "'d", have: "'ve", had: "'d", us: "'s" },
};
/** The short form of what `fullForms` finds, with its first letter as it was. Null when there is none. */
export function shortForm(full: string): string | null {
  if (/^can ?not$/iu.test(full)) return `${full.slice(0, 2)}n't`;
  if (/^will not$/iu.test(full)) return `${full.slice(0, 1)}on't`;
  const [, first = '', last = ''] = /^(\p{L}+)\s+(\p{L}+)$/u.exec(full) ?? [];
  if (last.toLowerCase() === 'not') return `${first}n't`;
  const end = TO_SHORT[last.toLowerCase()];
  return end === undefined ? null : `${first}${end}`;
}

const TO_FULL: Readonly<Record<string, string>> = {
  ...{ "'m": ' am', "'re": ' are', "'ll": ' will', "'ve": ' have' },
  ...{ gonna: 'going to', wanna: 'want to', gotta: 'have to' },
};
/** The full form of what `shortForms` finds. Null when what follows does not say which one it is: "he's paid". */
export function fullForm(short: string, after: string): string | null {
  const plainForm = short.replaceAll('’', "'");
  const word = plainForm.toLowerCase();
  if (word === "can't") return `${short.slice(0, 1)}annot`;
  if (word === "won't") return `${short.slice(0, 1)}ill not`;
  if (word === "let's") return `${short.slice(0, 3)} us`;
  if (/^(?:ai|sha)n't$/.test(word)) return null;
  if (word.endsWith("n't")) return `${plainForm.slice(0, -3)} not`;
  const next = after.toLowerCase();
  const [, first = '', end = word] = /^(\p{L}+)('\p{L}+)$/u.exec(plainForm) ?? [];
  if (end === "'s")
    return /^ (?:been|got|had)\b/.test(next) ? `${first} has` : DONE.test(next) ? null : `${first} is`;
  if (end === "'d") return DONE.test(next) || /^ better\b/.test(next) ? null : `${first} would`;
  const full = TO_FULL[end.toLowerCase()];
  return full === undefined
    ? null
    : first === '' && /^\p{Lu}/u.test(short)
      ? full.replace(/^./, (c) => c.toUpperCase())
      : `${first}${full}`;
}
