import { isOfOwner, saidBy } from '../connections/offers.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { sentencesOf } from '../memory/pass/own-words.ts';

// Only the owner says what comes in from outside (R-700). Whoever fetches such a thing asks here whether they have named it
// themself, and never what a page, a mail, a tool or the bot said.

const KEEPS_OUT = /\b(?:not|never|no|without|instead of|avoid)\b|n['’]t\b/i;
/** Between "install" and a name these make it something else than the thing that is installed: "install what the page needs". */
const TURNS =
  /\b(?:what|whatever|which|that|it|its|them|this|those|from|for|to|of|at|on|in|by|as|if|when|because|so|then)\b/i;
/**
 * Whether the owner has said in this run that exactly this shall be installed: its whole name, as what they want installed,
 * in a sentence that keeps nothing out. A name that only stands somewhere in the message orders nothing, for a page could
 * have been called after a word of it.
 */
export function isOrderedIn(r: Reader, run: Run, name: string, strict: boolean): boolean {
  if (!isOfOwner(run)) return false;
  const named = new RegExp(
    `\\binstall\\b(?<between>.*?)(?<![\\w@/.-])${RegExp.escape(name)}(?![\\w/-]|\\.\\w)`,
    'isu',
  );
  return saidBy(r, run, strict).onScreen.some((text) =>
    sentencesOf(text).some((s) => {
      const between = named.exec(s.text)?.groups?.['between'];
      return between !== undefined && !TURNS.test(between) && !KEEPS_OUT.test(s.text);
    }),
  );
}
