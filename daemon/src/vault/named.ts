import type { Place } from '../redact/withheld.ts';
import { COSTS, OF_A_PRICE } from './locks.ts';
import { isNumberOfAThing } from './reference.ts';
import { namesSecret } from './suspect.ts';
import { bare, hasDigit, tokens, wordSet } from './text.ts';

/** So far back in its sentence a word for a secret can name a value, and so near the name of what it opens. */
const [NEAR, WORDS, BESIDE] = [160, 10, 4];
/** "4471 for the shed", "4471 opens the shed", "4471 is the shed code": what leads from a number to what it opens. */
const LEADS_ON = /^(?:for|opens?|unlocks?|is|was)$/;
/** "We paid 4471 for the shed" */
const PAID =
  /^(?:pay|paying|spent|spend|spending|price|priced|prices|bill|billed|invoice|bought|sold|offer|offered)$/;
/** Words of a title that say nothing of what it is the title of. */
const NO_NAMES = wordSet('vault held back note login the my our for and end in doubt ending removed');

/**
 * Whether an ordinary word stands in a text as this secret: behind a word for a secret in its sentence, or behind the
 * name of what it opens. A number also before that name (LC-40). `title`: how the item is called, or its stand-in.
 */
export function namedAs(title: string): (text: string, at: Place) => boolean {
  const own = new Set(
    tokens(title.replace(/[\][:,]/g, ' '))
      .map((t) => bare(t.text))
      .filter((w) => w.length >= 3 && !NO_NAMES.has(w)),
  );
  const isNamedBehind = (text: string, at: Place, lead: readonly string[]): boolean => {
    const rest = text.slice(at.end, at.end + NEAR).split(/[.,;:!?](?=\s|$)|\n/)[0] ?? '';
    // "4471/2 for the shed" is another number.
    if (!/^["'”’)*`]*\s/.test(rest) || /[$€£]\s*$/.test(text.slice(0, at.start))) return false;
    const near = lead.slice(-WORDS).map(bare);
    if (near.some((w) => PAID.test(w) || COSTS.test(w) || OF_A_PRICE.test(w))) return false;
    const [first = '', ...then] = tokens(rest.replace(/^\S+/, '')).map((t) => bare(t.text));
    return LEADS_ON.test(first) && then.slice(0, BESIDE).some((w) => own.has(w));
  };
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
    const isNumber = hasDigit(text.slice(at.start, at.end));
    if (!isNamed && !(isNumber && isNamedBehind(text, at, words))) return false;
    if (!isNumber) return true;
    // "The code of the order is 4471"
    const near = text.slice(from, at.end + NEAR);
    return !isNumberOfAThing(near, { start: at.start - from, end: at.end - from }, tokens(near));
  };
}
