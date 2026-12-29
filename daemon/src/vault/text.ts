import { remembered } from '../redact/remembered.ts';

/** A piece of text between two blanks, by its place. */
export interface Token {
  text: string;
  start: number;
  end: number;
}

export const tokens = (text: string): Token[] =>
  [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));

export const wordSet = (...lines: string[]): ReadonlySet<string> =>
  new Set(lines.flatMap((line) => line.split(' ')));

/** How far one word is from another: a letter changed, missing, added or swapped with its neighbour. */
export function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...Array<number>(b.length).fill(0),
  ]);
  for (let k = 0; k <= b.length; k++) d[0]![k] = k;
  for (let i = 1; i <= a.length; i++) {
    for (let k = 1; k <= b.length; k++) {
      const cost = a[i - 1] === b[k - 1] ? 0 : 1;
      d[i]![k] = Math.min(d[i - 1]![k]! + 1, d[i]![k - 1]! + 1, d[i - 1]![k - 1]! + cost);
      if (i > 1 && k > 1 && a[i - 1] === b[k - 2] && a[i - 2] === b[k - 1]) {
        d[i]![k] = Math.min(d[i]![k]!, d[i - 2]![k - 2]! + 1);
      }
    }
  }
  return d[a.length]![b.length]!;
}

/** A word without the signs around it, in small letters. */
export const bare = remembered((s) => s.toLowerCase().replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, ''));

/** A value without the marks of the sentence around it. A mark that passwords use stays. */
export const trim = (s: string): string => s.replace(/^[("'“„]+/, '').replace(/[,.;:)"'”]+$/, '');
export function trimmed(t: Token): Token {
  const inner = trim(t.text);
  const start = t.start + t.text.indexOf(inner);
  return { text: inner, start, end: start + inner.length };
}
export const span = (list: readonly Token[], from: number, to: number): Token => {
  const [a, b] = [trimmed(list[from]!), trimmed(list[to]!)];
  return { text: '', start: a.start, end: b.end };
};

export const hasDigit = (s: string): boolean => /\d/.test(s);
const hasInnerCapital = (s: string): boolean => /[a-z][A-Z]/.test(s);
const hasSign = (s: string): boolean => /[!#$%^&*_+=?~-]/.test(s.slice(1));
/** A word of a sentence: letters, with at most a capital at its start and a mark at its end. */
export const isPlain = (s: string): boolean => /^["'(]?\p{Lu}?\p{Ll}*['’]?\p{Ll}*[.,;:!?)"']*$/u.test(s);
/** Nobody types a password as long as this. What the net knows it finds at any length. */
const LONGEST = 1_000;
/** "acc_01J…": the name of a row of ours. */
const IS_OUR_ID = /^[a-z]{2,8}_[\dA-HJKMNP-TV-Z]{26}$/;
/** "$200K+/year", "~€1.2M". */
const IS_PRICE = /^[~<>]?[$€£]\d[\d.,]*[kmb]?(?:bn)?(?![\p{L}\d])/iu;
/** Things that look odd and open nothing: addresses, files, ids, versions, code. */
export const isOther = (s: string): boolean =>
  s.length > LONGEST ||
  /:\/\/|^www\.|^[\w.+-]+@[\w-]+\.[\w.]+[.,;:]?$|\.(?:pdf|docx?|xlsx?|png|jpe?g|txt|md|ts|js|json|csv|zip)\W?$/i.test(
    s,
  ) ||
  /^[\w.-]+@\d/.test(s) ||
  /^[\da-f]{8}-[\da-f]{4}-/i.test(s) ||
  IS_OUR_ID.test(s) ||
  IS_PRICE.test(s) ||
  /^(?:WIFI:|process\.|--)[A-Za-z]/.test(s) ||
  // The name of a variable, or a topic. "#Maple!Fern6" and "$Maple6" were made up by somebody.
  /^\$(?:[a-z_]\w*|[A-Z][A-Z\d_]*|[A-Za-z_]+)$|^#[A-Za-z]\w*$/.test(s) ||
  /^[a-z]+(?:[-_/][a-z0-9]+)*[-/][a-z0-9-]+$/.test(s) ||
  /^v?\d+(?:\.\d+){1,3}$/.test(s) ||
  /[()[\]{}<>"]/.test(s);
/** Made to be a secret: letters with digits, and a sign or a capital inside. */
export const isStrong = remembered((raw): boolean => {
  const s = trim(raw);
  return (
    s.length >= 8 &&
    !isOther(s) &&
    /\p{L}/u.test(s) &&
    hasDigit(s) &&
    (hasInnerCapital(s) || /[!#$%^&*+=?~]/.test(s.replace(/\?$/, '')))
  );
});
/** Stronger still: small and capital letters, a digit and a sign. No name of a product is written so. */
export const isUnmistakable = (raw: string): boolean => {
  const s = trim(raw);
  return isStrong(s) && /\p{Ll}/u.test(s) && /\p{Lu}/u.test(s) && /[!#$%^&*+=?~]/.test(s);
};
/** Not a word of a sentence. */
export const isOdd = remembered((raw): boolean => {
  const s = trim(raw);
  return s.length >= 4 && !isOther(s) && !isPlain(s) && (hasDigit(s) || hasInnerCapital(s) || hasSign(s));
});
/** "McKinsey", "YouTube", "Coca-Cola": a capital inside and nothing else. So names are written, and few passwords. */
export const isWrittenAsName = remembered((raw): boolean =>
  /^\p{L}+(?:-\p{L}+)*$/u.test(
    trim(raw)
      .replace(/[?!]+$/, '')
      .replace(/['’]s$/, ''),
  ),
);
/** After `name /`: anything with a digit or a sign in it that is no word, address or file. */
export const isPairValue = (raw: string): boolean => {
  const s = trim(raw);
  return (
    s.length >= 6 &&
    !isPlain(s) &&
    (hasDigit(s) || hasSign(s) || hasInnerCapital(s)) &&
    !/:\/\/|@|\.\w{2,4}$/.test(s)
  );
};
export const isAddress = (raw: string): boolean => /^[\w.+-]+@[\w-]+\.[\w.]+$/.test(trim(raw));

export const endsClause = (t: Token): boolean => /[.;!?]$/.test(t.text) && !/\d[.]\d/.test(t.text);
/** The same at a place of a list: "no. 4471" and "Nr. 55120" go on. */
export const endsAt = (list: readonly Token[], i: number): boolean =>
  endsClause(list[i]!) &&
  !(/^(?:no|nr|num|núm)\.$/iu.test(list[i]!.text) && hasDigit(list[i + 1]?.text ?? ''));
export const endsMark = (t: Token): boolean => /[.,;!?)]$/.test(t.text);

/** A number at the end of a question or a call: no lock has these two signs. */
const asked = (s: string): string => trim(s).replace(/[?!]+$/, '');
export const isNumber = remembered(
  (s): boolean => /^[#*]?\d[\d-]*[#*]?$/.test(asked(s)) && asked(s).replace(/\D/g, '').length >= 3,
);
export const isShortNumber = (s: string): boolean => /^\d{1,4}$/.test(asked(s));
/** The number in this place, without the "?" of its sentence. */
export function onlyNumber(text: string, t: Token): Token {
  const said = text.slice(t.start, t.end);
  return { ...t, end: t.start + (/^[\d#*]/.test(said) ? said.replace(/[?!]+$/, '').length : said.length) };
}

/** Text as speech gives it: no digit, no capital, no mark. */
export const isDictated = (text: string): boolean => !/[\dA-Z.,:;/=]/.test(text);
export const NUMBER_WORDS = wordSet(
  'zero oh one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen',
  'eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred double triple',
);
/** The same elsewhere: only two of them side by side are a value, as "un" and "sei" are words of every day. */
export const NUMBERS_ELSEWHERE = wordSet(
  'null eins zwei zwo drei vier fünf sechs sieben acht neun zehn cero uno dos tres cuatro cinco seis siete ocho nueve',
  'zéro un deux trois quatre cinq six sept huit neuf due tre quattro cinque sei sette otto nove um dois três sete oito',
);
/** How people say the signs, and the letters between them. */
export const SPOKEN_SIGNS = wordSet(
  'dash star pound hash dot at capital underscore exclamation point left right',
);
export const isSpoken = (w: string): boolean =>
  NUMBER_WORDS.has(w) || SPOKEN_SIGNS.has(w) || /^[a-z]$/.test(w);

/** The first so many characters. No sign is cut in half, as an app could not read the message that holds one. */
export const atMost = (text: string, length: number): string =>
  text.slice(0, length).isWellFormed() ? text.slice(0, length) : text.slice(0, length - 1).toWellFormed();
