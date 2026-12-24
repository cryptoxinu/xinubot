/** Words that the owner put back, in the sentence they stood in, and where they stand in it. */
export interface KeptWords {
  thread: string;
  text: string;
  start: number;
  end: number;
}
export interface Span {
  start: number;
  end: number;
}

const isLineEnd = (c: string | undefined): boolean => c === undefined || c === '\n';
const isGap = (c: string | undefined): boolean => c === undefined || /\s/.test(c);

/** Whether a sentence can begin at `at`, or end there. */
function isBorder(text: string, at: number): boolean {
  if (isLineEnd(text[at - 1]) || isLineEnd(text[at])) return true;
  return isGap(text[at])
    ? /[.!?]/.test(text[at - 1] ?? '')
    : /[.!?] {1,2}$/.test(text.slice(Math.max(0, at - 3), at));
}

/** Where the line before this one begins that says something. */
function lineBefore(text: string, start: number): number {
  const lead = text.slice(0, start).trimEnd();
  return lead === '' ? start : lead.lastIndexOf('\n') + 1;
}

/**
 * The sentence, or the sentences, that a part of a text stands in. A part that is alone on its line belongs to the line
 * before it: "gate code:", and below it "4471".
 */
export function sentenceOf(thread: string, text: string, at: Span): KeptWords {
  let start = at.start;
  while (!isBorder(text, start)) start -= 1;
  let end = at.end;
  while (!isBorder(text, end)) end += 1;
  while (start < at.start && isGap(text[start])) start += 1;
  while (end > at.end && isGap(text[end - 1])) end -= 1;
  if (start === at.start && /^[.,;:!?]*$/.test(text.slice(at.end, end))) start = lineBefore(text, start);
  return { thread, text: text.slice(start, end), start: at.start - start, end: at.end - start };
}

/**
 * What the owner has put back, for as long as the messages that say so are there. It holds for the same sentence and the
 * same place in it: the same value in other words, or a part of a note in another place, is as secret as before (R-311,
 * point 4).
 */
export class KeptList {
  readonly #all = new Map<string, { k: KeptWords; n: number }>();

  add(k: KeptWords): () => void {
    const key = JSON.stringify([k.thread, k.text, k.start, k.end]);
    const now = this.#all.get(key) ?? { k, n: 0 };
    this.#all.set(key, { k, n: now.n + 1 });
    let there = true;
    return () => {
      if (!there) return;
      there = false;
      const left = (this.#all.get(key)?.n ?? 1) - 1;
      if (left > 0) this.#all.set(key, { k, n: left });
      else this.#all.delete(key);
    };
  }

  /** Whether this part of the text is such a place. With `thread`, only a sentence of that thread counts. */
  has(text: string, at: Span, thread?: string): boolean {
    if (this.#all.size === 0) return false;
    // A pattern can take the full stop of the sentence with the value.
    const end = at.start + text.slice(at.start, at.end).replace(/[.,;:!?)"'”]+$/, '').length;
    for (const { k } of this.#all.values()) {
      if (thread !== undefined && k.thread !== thread) continue;
      // Only where it would hold this part.
      const first = Math.max(0, end - k.end);
      const near = text.slice(first, Math.max(first, at.start - k.start + k.text.length));
      for (let i = near.indexOf(k.text); i >= 0; i = near.indexOf(k.text, i + 1))
        if (isBorder(text, first + i) && isBorder(text, first + i + k.text.length)) return true;
    }
    return false;
  }
}
