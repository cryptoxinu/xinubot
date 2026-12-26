import { sentencesOf } from '../../memory/pass/own-words.ts';
import { STANDING } from './cues.ts';
import { spokenPlainly } from './spoken.ts';
import { isSmallTalk } from './sure.ts';

/*
 * "Translate the next sentence into French. Always answer in German.": what follows is a text that the owner has in
 * hand, and no word to the bot. It teaches nothing, whoever takes it for a teaching (R-529, point 1). Nobody marks where
 * such a text ends, though: only its first sentence is surely in it. What comes after that may be for the bot again, so
 * code is not sure of it and the model that answers decides, with that mark (TK-26).
 */

const TEXT =
  '(?:sentences?|texts?|messages?|mails?|e-?mails?|letters?|lines?|words?|paragraphs?|posts?|tweets?|captions?|signs?|repl(?:y|ies)|quotes?|phrases?|poems?|passages?|notes?|satz|sätzen?|nachricht(?:en)?|frases?|mensajes?|phrases?)';
const POLITELY =
  '(?:(?:please|now|and|then|also|ok|okay|so|just|quickly|bitte|(?:can|could|would|will) you|i want you to|i need you to|help me(?: to)?)[ ,]+)*';
/** What is done with a text for somebody else. "Write down" and "send me" are for him. */
const PASS_ON =
  '(?:(?:write|type|print|draft|compose)(?! (?:it |this |that )?down)|(?:send|text|e-?mail|message|tell|forward|read|dictate|say|ask)(?! (?:me|us)(?![\\p{L}]))|reply to|respond to|answer (?:to )?(?:him|her|them|the)|post|tweet|publish|translate|proofread|rephrase|paraphrase|reword|summari[sz]e|spell|put up|übersetze?n?|schreibe?|schicke?|sende|traduce|escribe|envía|traduis|écris|envoie)';
/** What is done to a text that is there. */
const WORK_ON =
  '(?:check|fix|correct|improve|explain|analy[sz]e|shorten|expand|edit|review|look at|korrigiere?)';
/** "The following", and nothing after it but a text, a language or a person: not "the following photos". */
const FOLLOWING = `(?:the following|as follows|these|this|folgende\\p{L}*|lo siguiente|ce qui suit)(?:(?: \\p{L}+){0,2} ${TEXT}(?![\\p{L}])|(?=\\??$|,| (?:to|into|in|for|on|onto|as|aloud|out|by|with|and|please|now|nach|auf|ins|en|al|à)(?![\\p{L}])))`;
/** "The next" is said of invoices and chapters too, so it needs a word for what somebody says or types. */
const COMING =
  '(?:the next|den nächsten|die nächste|das nächste|la siguiente|el siguiente|la prochaine|le prochain)(?: \\p{L}+)?';
const SAID_NEXT =
  '(?:sentences?|lines?|words?|phrases?|paragraphs?|satz|sätzen?|zeilen?|frases?|líneas?|lignes?)(?![\\p{L}])';
const SENT_NEXT = '(?:texts?|messages?|passages?|nachricht(?:en)?|mensajes?)(?![\\p{L}])';
/** "Forward the next message to Ida" is of one that somebody sends him. */
const NOT_OF_MINE = '(?!(?:forward|read(?! out| aloud)|print|answer|reply|respond)(?![\\p{L}]))';
const start = (form: string): RegExp => new RegExp(`^${POLITELY}${form}`, 'u');
/** "Tell Tom:", "Write on the card:", "Translate into French:", and not "Draft replies:", which says how they are to be. */
const BEFORE_A_COLON = start(
  `(?!(?:write|type|print|draft|compose|read)(?![\\p{L}])(?!.* (?:to|on|for|him|her|them|out|aloud|(?:a|an|the) (?:\\p{L}+ ){0,2}${TEXT})(?![\\p{L}])))${PASS_ON}(?![\\p{L}])[^:]*$`,
);
const words = (most: number): string => `(?![\\p{L}])(?: [^\\s:]+){0,${most}}? `;
const POINTS_ON = [
  start(`${PASS_ON}${words(6)}${FOLLOWING}`),
  start(`${PASS_ON}${words(6)}${COMING} ${SAID_NEXT}`),
  start(`${NOT_OF_MINE}${PASS_ON}${words(6)}${COMING} ${SENT_NEXT}`),
  start(`${WORK_ON}${words(4)}(?:${FOLLOWING}|${COMING}) ?(?:\\p{L}+ ){0,2}?${TEXT}(?![\\p{L}])`),
  start(`${WORK_ON}${words(4)}(?:the following|this|these)(?:(?: \\p{L}+){0,2} ${TEXT})(?![\\p{L}])`),
];
/** A word of what the bot is to do each time, or of how: no text for somebody else begins here. */
const IS_FOR_THE_BOT =
  /(?<![\p{L}])(?:rules?|tasks?|skills?|your|always|never|whenever|every|each|from now on|in future|like this|(?:this|the following|the same) (?:way|manner|style|tone|form|format|order|language))(?![\p{L}])/u;
/** "Write to me in German: always." says how; "read this to me: ..." has a text and is for him all the same. */
const TO_HIM = /(?<![\p{L}])(?:to|for|with) (?:me|us|myself)(?![\p{L}])/u;
/**
 * A word that holds for good. After "Write mails to clients:" it says how they are to be, and after "Tell Tom:" it can be
 * a word to Tom, so with one of them only a text that is called one ("this message:") is surely a text (TK-31).
 */
const FOR_GOOD =
  /(?<![\p{L}])(?:always|never|whenever|every ?time|each time|any ?time|from (?:now|here|today) on|in (?:the )?future|going forward|by default|immer|nie|niemals|jedes mal|ab (?:jetzt|heute|sofort)|künftig|siempre|nunca|cada vez|de ahora en adelante|toujours|jamais|chaque fois|désormais|dorénavant)(?![\p{L}])/iu;
export const holdsForGood = (words: string): boolean =>
  FOR_GOOD.test(words) || STANDING.test(spokenPlainly(words));
/** "Reply to this kind of mail:", "Answer these mails:": it says how they are answered, and no text is there yet (TK-40). */
const ANSWERS_MANY = start(
  '(?:reply|respond|answer)(?: to)?(?: all)?(?: of)? (?:(?:this|these|that|those) (?:kinds?|sorts?|types?) of|these|those)(?: \\p{L}+){0,2} (?:mails?|e-?mails?|messages?|letters?|texts?|posts?|tweets?)$',
);
/** "Email: ann@example.com": alone before a colon it is no verb. */
const NAMES_A_FIELD = /^(?:e-?mail|text|message|post)$/u;
const ONE_SENTENCE =
  /(?<![\p{L}])(?:the next|this|den nächsten|la siguiente) (?:sentence|satz|frase|phrase|line)(?![\p{L}])/u;
const FORWARD =
  /(?<![\p{L}])(?:following|follows|next|folgende\p{L}*|nächste[nrs]?|siguiente|prochaine?|suit)(?![\p{L}])/u;
const QUOTED = /^\s*(?:"[^"]*"|“[^”]*”|„[^“”]*[“”]|«[^»]*»)[.!?]*/u;

/** `isSure`: it is in that text. Otherwise it may be, or it speaks to the bot again. */
export interface Dictated {
  start: number;
  end: number;
  isSure: boolean;
}
/** How a sentence begins a text: `at` is where the text starts when that is in the same sentence. */
function opening(sentence: string): {
  at: number | null;
  isOne: boolean;
  isSure: boolean;
  /** Nothing calls it a text, so a word that holds for good right after the colon leaves it open. */
  isPlain: boolean;
} | null {
  const colon = sentence.search(/:(?=\s|$)/u);
  const head = spokenPlainly(colon < 0 ? sentence : sentence.slice(0, colon));
  if (head === '' || IS_FOR_THE_BOT.test(head) || NAMES_A_FIELD.test(head)) return null;
  const isPointing = POINTS_ON.some((p) => p.test(head));
  const isToHim = TO_HIM.test(head);
  if (isToHim && !isPointing) return null;
  const about = {
    isOne: ONE_SENTENCE.test(head),
    isSure: !isToHim,
    isPlain: colon >= 0 && (!isPointing || ANSWERS_MANY.test(head)),
  };
  if (colon >= 0) {
    if (!isPointing && !BEFORE_A_COLON.test(head)) return null;
    return { at: /\p{L}/u.test(sentence.slice(colon + 1)) ? colon + 1 : null, ...about };
  }
  // "Send Tom this message." speaks of one that is there; "the following" and "the next" of one that comes.
  return isPointing && FORWARD.test(head) ? { at: null, ...about } : null;
}
/** The places in the owner's words that are or may be a text for somebody else, with the words that begin it. */
export function dictatedIn(words: string): Dictated[] {
  const all = sentencesOf(words);
  const places: Dictated[] = [];
  for (let i = 0; i < all.length; i += 1) {
    const s = all[i];
    const opens = s === undefined ? null : opening(s.text);
    if (s === undefined || opens === null) continue;
    const first = opens.at === null ? Math.min(i + 1, all.length - 1) : i;
    const from = opens.at === null ? (all[first]?.start ?? s.start) : s.start + opens.at;
    // A text in quotes ends where they do.
    const quoted = QUOTED.exec(words.slice(from))?.[0].length;
    const sure = quoted === undefined ? (all[first]?.end ?? s.end) : from + quoted;
    // "Write mails to clients: always formal." An empty line, like quotes, makes a text of what comes after it.
    const isText = !opens.isPlain || quoted !== undefined || /\n[ \t]*\n/u.test(words.slice(s.start, from));
    const isSure = opens.isSure && (isText || !holdsForGood(words.slice(from, sure)));
    places.push({ start: s.start, end: sure, isSure });
    let last = first;
    while (last + 1 < all.length && (all[last + 1]?.start ?? sure) < sure) last += 1;
    if (!opens.isOne && quoted === undefined) {
      const after = last;
      // An empty line ends the text, unless it stands before it.
      while (last + 1 < all.length && !/\n[ \t]*\n/u.test(words.slice(all[last]?.end, all[last + 1]?.start)))
        last += 1;
      const [next, end] = [all[after + 1], all[last]];
      if (last > after && next !== undefined && end !== undefined)
        places.push({ start: next.start, end: end.end, isSure: false });
    }
    i = last;
  }
  return places;
}

const MY_NEXT =
  /(?<![\p{L}])(?:my next|meine[nr]? nächste[nr]?|mi (?:próximo|siguiente)|mon prochain) (?:messages?|sentences?|texts?|e?-?mails?|words|lines?|paragraphs?|nachricht|satz|mensaje|frase)(?![\p{L}])/u;
/** What is done with a message that is no word to the bot. */
const HANDLED = start(
  `(?:${PASS_ON}|${WORK_ON}|turn|use|treat|take|put|include|quote|copy|convert|make)(?![\\p{L}])`,
);
const FOR_OTHERS =
  /my next \p{L}+ (?:is|goes|will be|will go|comes) (?:for|to|from|by|a (?:text|mail|letter|post|draft|quote|poem))(?! you(?![\p{L}]))/u;
/** He is about to teach, or asks to be listened to: the next message is read like any other. */
const TEACHES_NEXT =
  /(?<![\p{L}])(?:teach|learn|explain|(?:for|show|tell) you|instruct\p{L}*|carefully|listen|attention|remember|important|beibringen|erkläre|enseñ\p{L}*|expliqu\p{L}*)(?![\p{L}])/u;
/**
 * "Translate my next message into French.": what he sends after it is that text. `maybe`: it can be, and can be for the
 * bot as well. Null: nothing is said of the next message.
 */
export function announcesText(words: string): 'sure' | 'maybe' | null {
  const all = sentencesOf(words).filter((s) => !isSmallTalk(s.text));
  const said = all.map((s) => spokenPlainly(s.text)).find((x) => MY_NEXT.test(x));
  if (said !== undefined) {
    if (IS_FOR_THE_BOT.test(said) || TEACHES_NEXT.test(said)) return null;
    return HANDLED.test(said) || FOR_OTHERS.test(said) ? 'sure' : 'maybe';
  }
  const opens = opening(all.at(-1)?.text ?? '');
  return opens?.at !== null ? null : opens.isSure ? 'sure' : 'maybe';
}
