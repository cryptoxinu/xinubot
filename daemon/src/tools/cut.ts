import type { ContentBlock } from '../models/types.ts';

/** A longer result is kept as a file, and the model gets its two ends (rule 23). */
export const MAX_RESULT_CHARS = 16_000;
const HEAD_CHARS = 12_000;
const TAIL_CHARS = 2_000;

const isLowHalf = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
/** Cuts between characters: half of a pair is no text. */
export const headOf = (s: string, n: number): string => s.slice(0, isLowHalf(s.charCodeAt(n)) ? n - 1 : n);
export const tailOf = (s: string, n: number): string => {
  const at = Math.max(0, s.length - n);
  return s.slice(isLowHalf(s.charCodeAt(at)) ? at + 1 : at);
};

export const textLength = (content: readonly ContentBlock[]): number =>
  content.reduce((n, b) => n + (b.type === 'text' ? b.text.length : 0), 0);
export const wholeText = (content: readonly ContentBlock[]): string =>
  content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

/** The two ends of a text, with a line between them that says what is missing and where the whole is. */
export function ends(text: string, o: { head: number; tail: number; blob?: string }): string {
  if (text.length <= o.head + o.tail) return text;
  const left = text.length - o.head - o.tail;
  const where = o.blob === undefined ? '' : ` The whole text is the file ${o.blob}.`;
  return `${headOf(text, o.head)}\n[${left} characters are left out here.${where}]\n${tailOf(text, o.tail)}`;
}

/** The same content with its texts as one that is cut. Pictures stay. */
export function cutResult(content: readonly ContentBlock[], blob: string): ContentBlock[] {
  const text = ends(wholeText(content), { head: HEAD_CHARS, tail: TAIL_CHARS, blob });
  return [{ type: 'text', text }, ...content.filter((b) => b.type !== 'text')];
}
