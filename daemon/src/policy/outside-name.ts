import { PICTURE, visible } from './odd-characters.ts';

/** What Unicode calls a quote mark in any script, and what is drawn like one. Several in a row look like another one. */
const MARKS =
  /(?:[\p{Quotation_Mark}\x60\u00b4\u02b9-\u02bf\u02ca\u02cb\u02ce\u02cf\u02dd\u02ee\u02f4-\u02f6\u0374\u0384\u055a\u055d\u05f3\u05f4\u07f4\u07f5\u1fbd\u1fbf\u1fef\u1ffd\u1ffe\u2032-\u2037\u2057\u275b-\u2760\u276e\u276f\u3003\ua78c\u{1f676}-\u{1f678}]\p{M}*)+/gu;
/** An accent that stands on no letter is drawn as a mark of its own. */
const LOOSE = /(^|[\s'])\p{M}+/gu;
/** What ends a sentence in a script that puts no space behind it. */
const ENDS_ALONE = /(?![.!?])[\p{Sentence_Terminal}\uff1a\uff1b]+/gu;
/** What ends a sentence, or opens the next one. Within a word, as in "Node.js" or "v1.2", it does neither. */
const ENDS = /[.!?\u2026:;]+(?=[\s'])/gu;
/** More of a name says no more of what is meant. */
const MOST = 80;

/**
 * Words of somebody else that stand between quote marks of ours: nothing in them can be read as the closing one, so that
 * what they say after it could pass for a sentence of ours. What nobody would see is written out.
 */
export const insideQuotes = (words: string): string =>
  // The selector that keyboards write behind a picture is no riddle to anybody.
  words.split(PICTURE).map(visible).join('\ufe0f').replace(MARKS, "'").replace(LOOSE, '$1');

/**
 * The name that a stranger gave to something (a plug-in, a skill, a server, a thing of some maker), for a sentence of ours.
 * It is a name and no more: it closes no quote mark, ends no sentence and begins none, and pushes nothing out of sight. Done
 * twice it gives the same, so that a text that was signed can be made once more from what stands in it.
 */
export function outsideName(words: string, most = MOST): string {
  const one = insideQuotes(insideQuotes(words).replace(ENDS_ALONE, ' ')).replace(ENDS, ' ');
  const all = [...one.replace(/\s+/g, ' ').trim()];
  return all.length <= most ? all.join('') : `${all.slice(0, most - 1).join('')}…`;
}
