import type { Place } from '../redact/withheld.ts';
import { isNumberOfAThing } from './reference.ts';
import { namesSecret } from './suspect.ts';
import { bare, hasDigit, tokens, wordSet } from './text.ts';

/** So far back in its sentence a word for a secret can name a value, and so near the name of what it opens. */
const [NEAR, WORDS, BESIDE] = [160, 10, 4];
/** Words of a title that say nothing of what it is the title of. */
const NO_NAMES = wordSet('vault held back note login the my our for and may end sooner ending removed');

/**
 * Whether an ordinary word stands in a text as this secret: behind a word for a secret in its sentence, or behind the
 * name of what it opens. `title`: how the item is called, or its stand-in.
 */
export function namedAs(title: string): (text: string, at: Place) => boolean {
  const own = new Set(
    tokens(title.replace(/[\][:,]/g, ' '))
      .map((t) => bare(t.text))
      .filter((w) => w.length >= 3 && !NO_NAMES.has(w)),
  );
  return (text, at) => {
    const from = Math.max(0, at.start - NEAR);
    const lead =
      text
        .slice(from, at.start)
        .split(/[.!?](?=\s)|\n/)
        .at(-1) ?? '';
    const words = tokens(lead).map((t) => t.text);
    const isNamed =
      namesSecret(words.slice(-WORDS).join(' ')) || words.slice(-BESIDE).some((w) => own.has(bare(w)));
    if (!isNamed) return false;
    if (!hasDigit(text.slice(at.start, at.end))) return true;
    // "The code of the order is 4471"
    const near = text.slice(from, at.end + NEAR);
    return !isNumberOfAThing(near, { start: at.start - from, end: at.end - from }, tokens(near));
  };
}
