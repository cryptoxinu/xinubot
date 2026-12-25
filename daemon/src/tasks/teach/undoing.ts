import { DONE_THINGS, removesIn, undoesIn } from '../route/acts.ts';
import { spokenPlainly } from '../route/spoken.ts';

/** `yes`: they say it. `ask`: they may mean it. `no`: they speak of something else. */
export type SaysUndo = 'yes' | 'ask' | 'no';

/** What "undo" can stand beside and still be of the last change. */
const OF_THE_CHANGE =
  /(?<![\p{L}])(?:it|that|this|the|my|your|last|latest|changes?|one|thing|rules?|tasks?|back|again|please|just|now|you|i|we|made|did|learnt|learned|said|to|how|what|was|were|before|as|for|good|all|of|no|oh|ok|okay|sorry|wait|actually|and|no longer|any ?more)(?![\p{L}])/gu;
const POINTS = /(?<![\p{L}])(?:it|that|this|that one|this one)(?![\p{L}])/u;
const TURNS_DOWN =
  /(?<![\p{L}])(?:no|not|never ?mind|wrong|mistake|didn't|did not|don't|do not|shouldn't|scratch|scrap|drop|leave)(?![\p{L}])/u;
const ORDINARY = /(?<![\p{L}])(?:cancel|call off|stop|drop)(?![\p{L}])/u;

/**
 * Whether the owner's words ask for the last change to be taken back. A model says so of "Cancel my trip to Rome." and of
 * "Good night." as well, and a task was lost that way: the words have the last say, as they do for a removal (R-529).
 * `names`: what the task goes by.
 */
export function saysUndo(words: string, names: readonly string[]): SaysUndo {
  const plain = spokenPlainly(words);
  if (/\?\s*$/u.test(words) && !/^(?:can|could|would|will) you/u.test(plain)) return 'no';
  const left = (rest: string): boolean =>
    /[\p{L}\p{N}]/u.test(
      names
        .reduce((w, n) => (n === '' ? w : w.replaceAll(n.toLowerCase(), ' ')), rest)
        .replace(OF_THE_CHANGE, ' '),
    );
  const undoes = undoesIn(plain);
  if (undoes !== null) return !left(undoes) ? 'yes' : DONE_THINGS.test(undoes) ? 'no' : 'ask';
  const removes = removesIn(plain);
  if (removes !== null) {
    if (left(removes) || !POINTS.test(removes)) return 'no';
    return ORDINARY.test(plain) ? 'ask' : 'yes';
  }
  return POINTS.test(plain) && TURNS_DOWN.test(plain) && plain.split(' ').length <= 8 ? 'ask' : 'no';
}

/** "Save what you just did.", "Do it like that next time.": it points at work, and tells nothing of how it is done. */
const POINTS_AT_WORK =
  /^(?:(?:please|now|and|then|ok|okay|great|perfect|good|yes|that was (?:good|great|perfect)|can you|could you|i want you to)[ ,.]+)*(?:(?:save|keep|store|remember|memori[sz]e|learn|record|note)(?: down)? (?:(?:this|that|it|the steps)|(?:what|how|the way|everything) (?:you|we)(?:'ve| have)?(?: just)? (?:did|done|made|got|found|worked|handled|do|do it))(?: (?:this|that|it|there|here|just now|now))?|(?:do|handle|make|repeat|try) (?:it|that|this|the same)(?: (?:exactly|just))?(?: (?:like (?:that|this|you just did)|this way|that way|the same(?: way)?|again))?)(?:,? (?:as (?:a|your|my) (?:new )?(?:task|routine|procedure)|(?:for )?(?:the )?next time|for later|for the future|in (?:the )?future|every time|each time|from now on|always|again|please|thanks|thank you|for me))*$/u;
export const pointsAtWork = (words: string): boolean =>
  POINTS_AT_WORK.test(spokenPlainly(words).replace(/[.!]+$/u, ''));
