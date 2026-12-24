import { type Found, isSecretField } from './kinds.ts';

/** More things than this in one message are no message but a file. What comes after them is kept as it stands. */
export const MOST_FINDS = 200;
/** A field of the vault holds 64 KB, and a character takes at most four bytes, two of them each half of a pair. */
const LONGEST_NOTE = 16_000;

/** The text from `from` on as notes: over the limit nothing is let through (R-312). */
function* rest(text: string, from: number): Generator<Found> {
  for (let start = from; start < text.length;) {
    let end = Math.min(text.length, start + LONGEST_NOTE);
    // No sign of two halves is cut.
    if (end < text.length && !text.slice(start, end).isWellFormed()) end--;
    yield { start, end, kind: 'note', field: 'text', by: 'net' };
    start = end;
  }
}

/**
 * At most `MOST_FINDS` secrets over all the texts, each list in the order of its text. From the first one above it the
 * text is taken as it stands, and so is what later texts hold from their first find on.
 */
export function limited(
  texts: readonly string[],
  found: readonly (readonly Found[])[],
): { found: Found[][]; isOver: boolean } {
  let left = MOST_FINDS;
  let isOver = false;
  const out = texts.map((text, i) => {
    const list = found[i] ?? [];
    const kept: Found[] = [];
    for (const f of list) {
      if (isSecretField(f.kind, f.field) && left-- <= 0) {
        isOver = true;
        return [...kept, ...rest(text, f.start)];
      }
      kept.push(f);
    }
    return kept;
  });
  return { found: out, isOver };
}
