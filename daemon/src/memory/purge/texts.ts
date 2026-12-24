import type { SqlValue } from '../../store/index.ts';
import { holds, plain } from '../tombstones.ts';

/** A shorter value stands in too many places that say something else, so nobody looks for it. */
export const LEAST = 4;
const PREVIEW = 200;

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
    const low = String(raw).toLowerCase();
    const near = wanted.filter((w) => low.includes(w.word));
    if (near.length === 0) return null;
    const hit = textsIn(raw).find((x) => {
      const words = plain(x);
      return near.some((w) => holds(words, w.text));
    });
    return hit === undefined ? null : preview(hit);
  };
}
const longest = (text: string): string =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).reduce((a, b) => (b.length > a.length ? b : a), '');
export const preview = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > PREVIEW ? `${line.slice(0, PREVIEW - 1)}…` : line;
};
