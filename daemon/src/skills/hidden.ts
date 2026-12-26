/** What a text holds that whoever reads it on a screen does not see. */
export interface Hidden {
  characters: number;
  comments: number;
}

/**
 * Characters without width, those that turn the order of what follows, tags, and the selectors that can carry a text of
 * their own. The one that joins two pictures to one stays.
 */
const UNSEEN =
  /(?<!\p{Extended_Pictographic}\ufe0f?)\u200d|[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e0fff}]/gu;
/** One that is not closed hides all that follows. */
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;

/** The text as a person sees it, and how much was taken out. */
export function seen(text: string): { text: string; hidden: Hidden } {
  let [characters, comments] = [0, 0];
  const plain = text
    .replace(UNSEEN, () => (characters++, ''))
    // What stands around a comment can make a new one.
    .replace(COMMENT, () => (comments++, ''))
    .replaceAll('<!--', () => (comments++, ''));
  return { text: plain, hidden: { characters, comments } };
}
/** What a screen shows as no sign of its own, and could hide a part of what is signed. */
const UNSHOWN = /[^\P{Cc}\n\t]|[\u2028\u2029]/u;
export const hasUnshown = (text: string): boolean => UNSHOWN.test(text);
export const hidesNothing = (h: Hidden): boolean => h.characters === 0 && h.comments === 0;
