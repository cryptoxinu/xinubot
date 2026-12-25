import { sentencesOf } from '../../memory/pass/own-words.ts';
import { spokenPlainly } from './spoken.ts';

/*
 * "Translate the next sentence into French. Always answer in German.": what follows is a text that the owner has in
 * hand, and no word to the bot. It teaches nothing, whoever takes it for a teaching (R-529, point 1).
 */

const TEXT =
  '(?:sentences?|texts?|messages?|mails?|e-?mails?|letters?|lines?|words?|paragraphs?|posts?|tweets?|captions?|signs?|repl(?:y|ies)|quotes?|phrases?|poems?|passages?|notes?|sätze?n?|nachricht(?:en)?|frases?|mensajes?|phrases?)';
const POLITELY =
  '(?:(?:please|now|and|then|also|ok|okay|so|just|quickly|bitte|(?:can|could|would|will) you|i want you to|i need you to|help me(?: to)?)[ ,]+)*';
/** What is done with a text for somebody else. "Write down" and "send me" are for him. */
const PASS_ON =
  '(?:(?:write|type|print|draft|compose)(?! (?:it |this |that )?down)|(?:send|text|e-?mail|message|tell|forward|read|dictate|say|ask)(?! (?:me|us)(?![\\p{L}]))|reply to|respond to|answer (?:to )?(?:him|her|them|the)|post|tweet|publish|translate|proofread|rephrase|paraphrase|reword|summari[sz]e|spell|put up|übersetze?n?|schreibe?|schicke?|sende|traduce|escribe|envía|traduis|écris|envoie)';
/** What is done to a text that is there. */
const WORK_ON =
  '(?:check|fix|correct|improve|explain|analy[sz]e|shorten|expand|edit|review|look at|korrigiere?)';
const FOLLOWING =
  '(?:the following|as follows|the next|this|these|folgende\\p{L}*|den nächsten|die nächste|lo siguiente|la siguiente|ce qui suit)';
const start = (form: string): RegExp => new RegExp(`^${POLITELY}${form}`, 'u');
/** "Tell Tom:", "Write on the card:", "Translate into French:", and not "Draft replies:", which says how they are to be. */
const BEFORE_A_COLON = start(
  `(?!(?:write|type|print|draft|compose|read)(?![\\p{L}])(?!.* (?:to|on|for|him|her|them|out|aloud|(?:a|an|the) (?:\\p{L}+ ){0,2}${TEXT})(?![\\p{L}])))${PASS_ON}(?![\\p{L}])[^:]*$`,
);
const POINTS_ON = [
  start(`${PASS_ON}(?![\\p{L}])(?: [^\\s:]+){0,6}? ${FOLLOWING}(?:(?: \\p{L}+){0,2} ${TEXT})?(?![\\p{L}])`),
  start(`${WORK_ON}(?![\\p{L}])(?: [^\\s:]+){0,4}? ${FOLLOWING}(?: \\p{L}+){0,2} ${TEXT}(?![\\p{L}])`),
];
/** A word of what the bot is to do each time, or of how: no text for somebody else begins here. */
const IS_FOR_THE_BOT =
  /(?<![\p{L}])(?:rules?|tasks?|skills?|your|always|never|whenever|every|each|from now on|in future|like this|this way)(?![\p{L}])/u;
const ONE_SENTENCE =
  /(?<![\p{L}])(?:the next|this|den nächsten|la siguiente) (?:sentence|satz|frase|phrase|line)(?![\p{L}])/u;
const FORWARD = /(?<![\p{L}])(?:following|follows|next|folgende\p{L}*|nächsten?|siguiente|suit)(?![\p{L}])/u;

interface Place {
  start: number;
  end: number;
}
/** How a sentence begins a text: `at` is where the text starts when that is in the same sentence. */
function opening(sentence: string): { at: number | null; isOne: boolean } | null {
  const colon = sentence.search(/:(?=\s|$)/u);
  const head = spokenPlainly(colon < 0 ? sentence : sentence.slice(0, colon));
  if (head === '' || IS_FOR_THE_BOT.test(head)) return null;
  const isPointing = POINTS_ON.some((p) => p.test(head));
  const isOne = ONE_SENTENCE.test(head);
  if (colon >= 0) {
    if (!isPointing && !BEFORE_A_COLON.test(head)) return null;
    const isInside = /\p{L}/u.test(sentence.slice(colon + 1));
    return { at: isInside ? colon + 1 : null, isOne };
  }
  // "Send Tom this message." speaks of one that is there; "the following" and "the next" of one that comes.
  return isPointing && FORWARD.test(head) ? { at: null, isOne } : null;
}
/** The places in the owner's words that are a text for somebody else, with the words that begin it. */
export function dictatedIn(words: string): Place[] {
  const all = sentencesOf(words);
  const places: Place[] = [];
  for (let i = 0; i < all.length; i += 1) {
    const s = all[i];
    const opens = s === undefined ? null : opening(s.text);
    if (s === undefined || opens === null) continue;
    let last = i;
    if (opens.isOne) last = opens.at === null ? i + 1 : i;
    else
      while (last + 1 < all.length) {
        const gap = words.slice(all[last]?.end, all[last + 1]?.start);
        // An empty line ends the text, unless it stands before it.
        if (/\n[ \t]*\n/u.test(gap) && (last > i || opens.at !== null)) break;
        last += 1;
      }
    last = Math.min(last, all.length - 1);
    places.push({ start: s.start, end: all[last]?.end ?? s.end });
    i = last;
  }
  return places;
}
/** "Translate my next message into French.": what he sends after it is that text. */
export const announcesText = (words: string): boolean => {
  const last = sentencesOf(words).at(-1);
  if (last === undefined) return false;
  if (/(?<![\p{L}])my next (?:message|sentence|text|mail|words)(?![\p{L}])/iu.test(last.text)) return true;
  return opening(last.text)?.at === null;
};
