import { XinuError } from '../../errors.ts';

/**
 * What has to go, in every form in which it is usually written (L50, rules 21 and 24). Whoever looks for the places and
 * whoever looks for what is left over use the same forms, and nothing else of each other.
 */
export interface Target {
  /** Letters and digits alone, each form once. */
  forms: string[];
  /** First and last part of a name, between which one more may stand. */
  around?: [string, string];
  /** Found inside longer words and numbers too, as the number of an account is that stands behind other digits. */
  isAnywhere: boolean;
}

/** Letters that do not come apart into a plain one and its mark. */
const PLAIN: Readonly<Record<string, string>> = {
  ...{ ß: 'ss', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', æ: 'ae', œ: 'oe', ı: 'i' },
};
/** What a program that reads pictures takes for each other. */
const ALIKE: Readonly<Record<string, string>> = { o: '0', l: '1', i: '1', s: '5', b: '8', z: '2' };
type Sort = 'none' | 'digit' | 'small' | 'large';
const IS_SIGN = /[\p{L}\p{N}]/u;
/** Scripts that set no blanks between words. */
const NO_BLANKS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const MOST_MIDDLE = 20;
/** Behind a name: "Millers", "Millern". */
const ENDING = 2;
/** So many digits belong to one thing alone, wherever they stand. */
const LONG_NUMBER = 4;

interface Folded {
  signs: string;
  /** Of each sign: where it stood, as a place in the text. */
  at: number[];
  /** Of each sign: whether a word begins with it. */
  starts: boolean[];
}
function fold(text: string): Folded {
  const out: Folded = { signs: '', at: [], starts: [] };
  let before: Sort = 'none';
  let at = 0;
  for (const one of text) {
    const code = one.charCodeAt(0);
    // Most signs are plain ones, and a long text has millions of them.
    if (code < 128) {
      const [isDigit, isLarge] = [code >= 48 && code <= 57, code >= 65 && code <= 90];
      const kind: Sort = isDigit ? 'digit' : isLarge ? 'large' : code >= 97 && code <= 122 ? 'small' : 'none';
      if (kind !== 'none') {
        out.signs += isLarge ? String.fromCharCode(code + 32) : one;
        out.at.push(at);
        out.starts.push(
          before === 'none' || isDigit !== (before === 'digit') || (isLarge && before === 'small'),
        );
      }
      before = kind;
      at += 1;
      continue;
    }
    const plain = one.normalize('NFKD').replaceAll(/\p{M}/gu, '');
    const kind: Sort = !IS_SIGN.test(plain)
      ? // A mark of its own, or a sign that nobody sees, ends no word.
        /^[\p{M}\p{Cf}]*$/u.test(one)
        ? before
        : 'none'
      : /\p{N}/u.test(plain)
        ? 'digit'
        : /\p{Lu}/u.test(plain)
          ? 'large'
          : 'small';
    let isFirst =
      before === 'none' ||
      (kind === 'digit') !== (before === 'digit') ||
      (kind === 'large' && before === 'small');
    for (const c of plain.toLowerCase())
      for (const sign of PLAIN[c] ?? c) {
        if (!IS_SIGN.test(sign)) continue;
        out.signs += sign;
        // A sign outside the first plane takes two places in a text, and so does the list.
        for (let i = 0; i < sign.length; i++) {
          out.at.push(at);
          out.starts.push(isFirst && i === 0);
        }
        isFirst = false;
      }
    before = kind;
    at += one.length;
  }
  return out;
}
const signsOf = (text: string): string => fold(text).signs;
const alike = (signs: string): string => signs.replaceAll(/[olisbz]/g, (c) => ALIKE[c] ?? c);

/** Umlauts that are written with two letters, and the other way round. */
function spelled(text: string): string[] {
  const long = text.normalize('NFC').replaceAll(/[äöü]/gi, (c) => `${c.normalize('NFKD').charAt(0)}e`);
  const own = signsOf(text);
  return [own, signsOf(long), own.replaceAll(/([aou])e/g, '$1')];
}

export function targetOf(text: string): Target {
  const own = signsOf(text);
  if (own.length < 2)
    throw new XinuError('invalid_argument', 'a target needs at least two letters or digits');
  const digits = own.replaceAll(/\P{N}/gu, '').length;
  const isAnywhere = digits >= LONG_NUMBER || NO_BLANKS.test(text);
  const words = text.split(/[\s,]+/).filter((w) => signsOf(w) !== '');
  const isName = digits === 0 && words.length >= 2 && words.length <= 5;
  const [first = '', last = ''] = [words[0], words.at(-1)];
  const middle = words.slice(1, -1);
  const written = isName
    ? [
        text,
        `${first} ${last}`,
        `${last} ${first}`,
        `${last} ${words.slice(0, -1).join(' ')}`,
        `${first.charAt(0)} ${last}`,
        `${first} ${middle.map((w) => w.charAt(0)).join(' ')} ${last}`,
      ]
    : [text];
  const forms = [...new Set(written.flatMap(spelled))].filter((f) => f.length >= 2);
  return {
    ...{ forms, isAnywhere },
    ...(isName ? { around: [signsOf(first), signsOf(last)] as [string, string] } : {}),
  };
}

export interface Hit {
  /** Places in the text; `to` is behind the last sign. */
  from: number;
  to: number;
}
/** Where a text holds a target. `isRecognised`: a program has read it off a picture, and may have taken an l for a 1. */
export function hitsIn(text: string, targets: readonly Target[], isRecognised = false): Hit[] {
  const folded = fold(text);
  const { at, starts } = folded;
  const signs = isRecognised ? alike(folded.signs) : folded.signs;
  const own = (form: string): string => (isRecognised ? alike(form) : form);
  const hits: Hit[] = [];
  const isEnd = (i: number): boolean => i >= at.length || starts[i] === true;
  /** Behind the last sign of the word, when no more than an ending follows. A number has none. */
  const endOf = (i: number): number | null => {
    const most = /\p{N}/u.test(folded.signs.charAt(i - 1)) ? 0 : ENDING;
    for (let n = 0; n <= most; n++) if (isEnd(i + n)) return i + n;
    return null;
  };
  const add = (from: number, to: number): void => {
    const [first, last] = [at[from] ?? 0, at[to - 1] ?? 0];
    const wide = (text.codePointAt(last) ?? 0) > 0xffff ? 2 : 1;
    hits.push({ from: first, to: last + wide });
  };
  for (const { forms, around, isAnywhere } of targets) {
    for (const form of forms.map(own))
      for (let i = signs.indexOf(form); i >= 0; i = signs.indexOf(form, i + 1)) {
        const end = isAnywhere ? i + form.length : endOf(i + form.length);
        if (end !== null && (isAnywhere || starts[i] === true)) add(i, end);
      }
    if (around === undefined) continue;
    const [first, last] = around.map(own) as [string, string];
    for (let i = signs.indexOf(first); i >= 0; i = signs.indexOf(first, i + 1)) {
      const middle = i + first.length;
      if (starts[i] !== true || starts[middle] !== true) continue;
      const next = starts.indexOf(true, middle + 1);
      if (next < 0 || next - middle > MOST_MIDDLE || !signs.startsWith(last, next)) continue;
      // Between the two stands a name or the first letter of one, and no "and".
      const end = /\p{Lu}/u.test(text.charAt(at[middle] ?? 0)) ? endOf(next + last.length) : null;
      if (end !== null) add(i, end);
    }
  }
  return hits;
}
