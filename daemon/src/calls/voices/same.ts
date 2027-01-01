const SPOKEN: Readonly<Record<string, string>> = Object.fromEntries(
  [
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
  ].map((word, n) => [word, String(n)]),
);

/** Only what a listener hears: no case, no signs, and one form for each number. */
const heard = (text: string): string =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[’']/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => SPOKEN[w] ?? w)
    .join('');

/** Whether these are the words that were to be read out, and no others. */
export const sameWords = (a: string, b: string): boolean => heard(a) === heard(b);
