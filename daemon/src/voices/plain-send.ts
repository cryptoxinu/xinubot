import { aboutStyle } from './remarks.ts';

/*
 * What a plain request to send looks like. Once the owner asks for a message, each part of what they say has to be one of
 * the few forms below, or the message waits for their tap. So words that nobody thought of hold it too. A new form belongs
 * here only when nothing said in it could mean "not yet" or "not like this".
 */

export const VERB = `(?:text|message|e-?mail|mail|answer|reply|write|tell|ask|ping|remind|thank|respond|send)`;
export const CHANGE =
  '(?:draft|rewrite|redo|rephrase|reword|change|correct|fix|replace|shorten|add|remove|drop|cut|include|mention|say|try)';
export const FILLER =
  '(?:please|and|then|now|ok|okay|yes|yeah|sure|also|so|just|well|hey|hi|do|still|again|but|first|go ahead)';
/** How somebody asks for something: the verb comes first, or right after "can you" or "I want you to". */
export const ASKING =
  `^(?:${FILLER}[\\s,]+)*(?:(?:can|could|would|will) you\\s+|you (?:can|may|should|must)\\s+` +
  `|i(?: would|'d)? (?:want|need|like) you to\\s+|let's\\s+)?(?:${FILLER}\\s+)*`;
export const REQUEST = new RegExp(`${ASKING}${VERB}\\b`, 'iu');

export const NOT = "(?:don't|do not|never|not|won't|no need to|stop|without)";
export const FIELD = '(?:subject|body|text|message)';

const WORD = "[\\p{L}\\p{N}][\\p{L}\\p{N}'&/-]*";
const DET = `(?:the|an?|my|our|your|her|his|their|this|that|these|those|both|all|${WORD}'s)`;
const ADDRESS = '[^\\s,:]+@[^\\s,:]+';
const NAME = `(?-i:\\p{Lu})[\\p{L}'-]*`;
/** "Mira Holt", "her", "the others", "it", an address. What the owner wants told or sent to themself is no plain send. */
const WHOM = `(?!(?:me|us|myself)\\b)(?:${ADDRESS}|(?:the|my|our) ${WORD}|${WORD}(?: ${NAME})?)`;
const WHOM_ALL = `${WHOM}(?: (?:and|&) ${WHOM})*`;
const THING = `(?:${DET} ${WORD}(?: ${WORD})?|it|this|that|these|those)`;
/** "On my word" and "with my blessing" are no part of the message. */
const MORE = `(?: (?!to (?:me|us|myself)\\b)(?:(?:about|for|of|from|to) (?:${ADDRESS}|(?:${DET} )?${WORD}(?: ${WORD})?)|(?:on|with|in|at) (?!.*\\b(?:me|my|mine|i)\\b)(?:${DET} )?${WORD}(?: ${WORD})?))`;
const HOW = '(?: (?:now|today|again|back|too|please|thanks|asap|right away|as is|quickly|briefly|politely))';

const form = (source: string): RegExp => new RegExp(`${source}$`, 'iu');
const PLAIN: readonly RegExp[] = [
  form(`^(?:(?:${FILLER}|thanks|thank you|great|good)\\s*)*`),
  // "Email Mira the plan for Friday", "send it to Mira now". A bare "ask Ben" may be what has to happen first.
  form(
    `${ASKING}(?!ask \\S+$)${VERB}(?: (?:it|back|again))?(?: to)?(?: ${WHOM_ALL})?(?: ${THING})?${MORE}{0,3}${HOW}*`,
  ),
  // What she is told or asked is hers.
  form(`${ASKING}(?:tell|ask|remind) ${WHOM_ALL} .+`),
  form(
    `${ASKING}${VERB}(?: to)? ${WHOM_ALL}(?: back)? (?:that|where|when|how|what|who|why|if|whether|to say|saying) .+`,
  ),
  // Named fields, whose quotes are taken out by now.
  form(
    `${ASKING}(?=.*:)${VERB}(?: to)? ${WHOM_ALL}(?:,?(?: and)?(?: with)?(?: the)? (?:${FIELD}|saying)(?:: (?:""|${WORD}))?){0,3}(?:: "")?`,
  ),
  form(`^(?:and )?(?:with )?(?:the )?${FIELD}: ?(?:""|${WORD})(?:: "")?`),
  // What is to stand in it.
  form(`${ASKING}(?:add|include|mention|say)(?: that .+| ${THING}${MORE}{0,2})`),
  form(
    `${ASKING}(?:rewrite|redo|rephrase|reword|change|correct|fix|replace|shorten) ${THING}(?: (?:more|less) ${WORD})?${MORE}{0,2}`,
  ),
  form(`^(?:${FILLER}\\s+)*${NOT} (?:mention|include|add|say|change|rewrite) ${THING}${MORE}{0,2}`),
  form(`^(?:${FILLER}\\s+)*let me know`),
  // A yes to what was asked for before. Of "do it" the caller has taken the "do" away with the other small words.
  form(`^(?:${FILLER}[\\s,]+)*(?:you (?:may|can)|it)${HOW}*`),
];
/** The message itself behind a colon, to the end of the sentence: only the words that stand there can go out. */
const DICTATED = form(
  `${ASKING}${VERB}(?: to)? ${WHOM_ALL}(?:,?(?: and)?(?: with)?(?: the)? (?:${FIELD}: ?${WORD}|${FIELD}|saying))?: ?(?!.*"").+`,
);
const STYLE = new RegExp(`${ASKING}(?:make|keep) it (.+)$`, 'iu');
/** "Write to Ann, Ben and Nora." */
const NAMES = new RegExp(`^(?:(?:and|&) )?${NAME}(?: ${NAME})?(?: (?:and|&) ${NAME}(?: ${NAME})?)*$`, 'iu');

const isKnown = (part: string): boolean => {
  const how = STYLE.exec(part)?.[1];
  return (how !== undefined && aboutStyle(how) === how) || PLAIN.some((f) => f.test(part));
};
const ONE_WORD = new RegExp(`^${WORD}$`, 'iu');
const TELL_ME = /(?:,? and)?(?: then)? let me know$/iu;
const BREAK = /[,;()…–—]|\s-+\s|\s+and\s+(?=(?:make|keep) it )/iu;

/**
 * Whether each part of a sentence is surely understood, and none keeps the message back. `clauses`: the same sentence, cut
 * before each thing that is asked for. A word in front of the request is a name or a greeting.
 */
export function isPlain(sentence: string, clauses: readonly string[]): boolean {
  if (DICTATED.test(sentence)) return true;
  const parts = clauses.flatMap((c) =>
    c
      .replace(TELL_ME, '')
      .split(BREAK)
      .map((p) => p.trim()),
  );
  const first = parts.findIndex((p) => REQUEST.test(p));
  const isList = parts.some((p) => NAMES.test(p) && / (?:and|&) |^(?:and|&) /.test(p));
  return parts.every(
    (p, n) => p === '' || isKnown(p) || (n < first ? ONE_WORD.test(p) : n > first && isList && NAMES.test(p)),
  );
}
