import type { SqlValue } from '../../store/index.ts';
import { UNSPACED, bare, holds, plain } from '../tombstones.ts';

/** A shorter value stands in too many places that say something else, so nobody looks for it. */
export const LEAST = 4;
const PREVIEW = 200;

interface Least {
  words: number;
  letters: number;
  /** Letters of a script without borders of words. */
  unspaced: number;
}
/** From here on a text is nobody else's. Below that, "Two keys" and "See you on Monday" stand in many notes. */
const OWN_TEXT: Least = { words: 5, letters: 24, unspaced: 10 };
const OWN_PART: Least = { words: 8, letters: 40, unspaced: 16 };
/** Shorter ones would only name half of the notes to the owner. */
const LEAST_WORDS = 3;

const wordsIn = (text: string): number => text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
const isAtLeast = (text: string, least: Least): boolean =>
  UNSPACED.test(text)
    ? text.length >= least.unspaced
    : text.length >= least.letters && wordsIn(text) >= least.words;
/** Whether the same words elsewhere are this text, and not just something else that somebody said. */
export const isOwnText = (text: string): boolean => isAtLeast(text.trim(), OWN_TEXT);
/** The same of a sentence or a line of a longer text. */
export const isOwnPart = (text: string): boolean => isAtLeast(text.trim(), OWN_PART);
/** Whether the owner is shown where a text stands that is too short to be known by. */
export const isShown = (text: string): boolean => wordsIn(text) >= LEAST_WORDS;

/** By which texts the same is found elsewhere. `isShort`: it could be anybody's, so nothing goes for it. */
export function soughtIn(text: string): { text: string; isShort: boolean }[] {
  const found = new Map<string, boolean>();
  const add = (part: string, isOwn: (part: string) => boolean): void => {
    // On one line: where it runs over several is seen where it stands.
    const flat = part.replace(/\s+/g, ' ').trim();
    if (isOwn(flat)) found.set(flat, false);
    // A code is a single word that few others say.
    else if ((isShown(flat) || /\p{N}/u.test(flat)) && !found.has(flat)) found.set(flat, true);
  };
  add(text, isOwnText);
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length > 1) for (const line of lines) add(line, isOwnPart);
  return [...found].map(([one, isShort]) => ({ text: one, isShort }));
}

/** Every text in a stored value: the names, words and numbers of JSON, or the text itself. */
export function textsIn(raw: SqlValue): string[] {
  if (raw === null || raw instanceof Uint8Array) return [];
  const text = String(raw);
  if (!/^\s*[[{"]/.test(text)) return [text];
  try {
    const out: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === 'string' || typeof v === 'number') out.push(String(v));
      else if (Array.isArray(v)) v.forEach(walk);
      else if (typeof v === 'object' && v !== null)
        for (const [k, x] of Object.entries(v)) {
          out.push(k);
          walk(x);
        }
    };
    walk(JSON.parse(text));
    return out;
  } catch {
    return [text];
  }
}

/** The first text in a value that holds one of those looked for, cut for a card. */
export type Finder = (raw: SqlValue) => string | null;
export function finderOf(texts: readonly string[]): Finder {
  const wanted = [...new Set(texts.map(plain))]
    .filter((text) => text.length >= LEAST)
    .map((text) => ({ text, word: longest(text) }))
    .filter((w) => w.word !== '');
  return (raw) => {
    if (raw === null || raw instanceof Uint8Array) return null;
    // Most values hold none of the words, and are not taken apart.
    const low = bare(String(raw));
    const near = wanted.filter((w) => low.includes(w.word));
    if (near.length === 0) return null;
    const has = (x: string): boolean => {
      const words = plain(x);
      return near.some((w) => holds(words, w.text));
    };
    const hit = textsIn(raw).find(has);
    return hit === undefined ? null : preview(closest(hit, has));
  };
}
/** The line that has it, without the marks of a record that a program has written into a text. */
function closest(text: string, has: (x: string) => boolean): string {
  const line = text.split('\n').find(has) ?? text;
  const inner = textsIn(line).find(has) ?? line;
  return inner.length < text.length ? closest(inner, has) : inner;
}
const longest = (text: string): string =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).reduce((a, b) => (b.length > a.length ? b : a), '');
export const preview = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > PREVIEW ? `${line.slice(0, PREVIEW - 1)}…` : line;
};

/** What a program writes for itself: an id, a digest, the name of a kind. */
const CODE = /^(?:[a-z][a-zA-Z0-9]*(?:[_:.\-/][\w\-/.]*)?|[0-9a-f]{16,}|[\d.:+-]+)$/;
/** The first thing in a stored value that reads as words, for a card. Empty when it has none. */
export function saidIn(raw: SqlValue): string {
  if (raw === null || raw instanceof Uint8Array) return '';
  const text = String(raw);
  if (!/^\s*[[{"]/.test(text)) return CODE.test(text.trim()) ? '' : text;
  const walk = (v: unknown): string =>
    typeof v === 'string'
      ? saidIn(v)
      : typeof v === 'object' && v !== null
        ? (Object.values(v)
            .map(walk)
            .find((x) => x !== '') ?? '')
        : '';
  try {
    return walk(JSON.parse(text));
  } catch {
    return text;
  }
}
