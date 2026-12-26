import { wrong } from '../limits.ts';

/** The widths of the plain signs from the blank to the tilde in Arial, in thousandths of the size of the letters. */
const WIDTHS = [
  ...[278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278],
  ...[556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556],
  ...[1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778],
  ...[667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556],
  ...[333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556],
  ...[556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
];
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u;
/** About how wide a text is, for a file whose letters the app brings. A little more in doubt. */
export function widthIn(text: string, size: number, isBold = false): number {
  let sum = 0;
  for (const sign of text.normalize('NFD')) {
    if (/\p{M}/u.test(sign)) continue;
    sum += WIDTHS[sign.charCodeAt(0) - 32] ?? (WIDE.test(sign) ? 1_000 : 620);
  }
  return (sum / 1_000) * size * (isBold ? 1.07 : 1);
}
/** How many lines a text takes in a box of this width. */
export function linesIn(text: string, size: number, width: number, isBold = false): number {
  let count = 0;
  for (const line of text.split('\n')) {
    let used = 0;
    count++;
    for (const word of line.split(/\s+/)) {
      const own = widthIn(word, size, isBold);
      const blank = used === 0 ? 0 : widthIn(' ', size, isBold);
      if (used > 0 && used + blank + own > width) [count, used] = [count + 1, own];
      else used += blank + own;
      while (used > width) [count, used] = [count + 1, used - width];
    }
  }
  return count;
}

// eslint-disable-next-line no-control-regex -- signs that no XML can hold
const NO_XML = /[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/;
export function checkLetters(text: string): void {
  if (NO_XML.test(text) || !text.isWellFormed()) throw wrong('the text has signs that no document can hold');
}

/** Signs that say where a word may break and are seen as a mark, or not at all, in a new file. */
const UNSEEN = /[\u00ad\u200b\u2060\ufeff]/g;
export const withoutUnseen = (text: string): string => text.replaceAll(UNSEEN, '');
/** Those too that join letters or turn the way in which they run, which a file drawn letter by letter does not know. */
const JOINING = /[\u00ad\u200b-\u200f\u2060\ufeff\u202a-\u202e\u2066-\u2069]/g;
export const drawnAlone = (text: string): string => text.replaceAll(JOINING, '');

const FROM_RIGHT = String.raw`\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}`;
const RIGHT = new RegExp(`[${FROM_RIGHT}]`, 'u');
const FIRST = new RegExp(`[${FROM_RIGHT}]|\\p{L}`, 'u');
/** Whether it has letters that are written from right to left, and whether the whole of it is, by its first letter. */
export const hasFromRight = (text: string): boolean => RIGHT.test(text);
export const isFromRight = (text: string): boolean => RIGHT.test(FIRST.exec(text)?.[0] ?? '');

const PARTS_LEFT = new RegExp(`[${FROM_RIGHT}\\p{M}](?:[^\\p{L}]*[${FROM_RIGHT}\\p{M}]+)*`, 'gu');
const PARTS_RIGHT = new RegExp(
  `(?:(?![${FROM_RIGHT}])\\p{L})(?:[^${FROM_RIGHT}\\n]*(?:(?![${FROM_RIGHT}])[\\p{L}\\p{N}]))?`,
  'gu',
);
/**
 * A text in pieces of one way each. In a paragraph from right to left the blanks and signs between belong to it, and in
 * one from left to right only what stands between two such words.
 */
export function waysOf(text: string, isRight: boolean): { text: string; isRight: boolean }[] {
  if (!isRight && !hasFromRight(text)) return [{ text, isRight: false }];
  const out: { text: string; isRight: boolean }[] = [];
  const put = (piece: string, way: boolean): void =>
    void (piece === '' || out.push({ text: piece, isRight: way }));
  let at = 0;
  for (const m of text.matchAll(isRight ? PARTS_RIGHT : PARTS_LEFT)) {
    put(text.slice(at, m.index), isRight);
    put(m[0], !isRight);
    at = m.index + m[0].length;
  }
  put(text.slice(at), isRight);
  return out;
}

/** A figure with its unit or sign: a column of such stands to the right. */
const FIGURE = /^[-+−(]?\s?(?:\p{Sc}\s?|[A-Z]{3}\s)?\d[\d.,' \u00a0]*\)?\s?(?:%|\p{Sc}|[A-Z]{3})?$/u;
export const areFigures = (column: readonly string[]): boolean => {
  const filled = column.map((c) => c.replaceAll('*', '')).filter((c) => c !== '');
  return filled.length > 0 && filled.every((c) => FIGURE.test(c));
};
