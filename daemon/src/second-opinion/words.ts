import { STOP_WORDS } from '@xinu/proto/stop-words';

/**
 * What the owner's own words say about a second opinion. `alone`: the message is nothing else, so it is about the last
 * answer. `inside`: it stands beside a question, or names one, and counts once that has been answered. Whoever calls it
 * leaves out every word of another hand.
 */
export type Wish = 'alone' | 'inside' | null;

const MANNERS =
  /^(?:(?:ok|okay|and|now|then|also|please|hey|great|thanks|thank you|hm+),? )*(?:(?:can|could|would|will) you (?:please |also )?|(?:i|we)(?:'d| would) (?:also )?like (?:you to |to )?|(?:i|we) (?:also )?(?:want|need) (?:you to |to )?|let's |let us )?(?:please |also |then )?/;
const OTHER =
  '(?:another|a different|some other|one other)(?: ai| language)? (?:model|maker|ai|company|provider)';
const VERB = '(?:get|give|fetch|find|bring|have|ask for|show)(?: me| us)? ';
const OF_IT =
  '(?:on|about|for) (?:this|that|it|the above|(?:your|the|this|that)(?: last| first)? (?:answer|reply|one))';
const FROM = `(?:from|of|by|with) ${OTHER}`;
const END = '(?:,? (?:too|as well|also|now|then|please|thanks|thank you))*$';

const OPINION = new RegExp(
  `^(?:${VERB})?(?:a |another )?second opinion(?: ${FROM})?(?: ${OF_IT})?(?: ${FROM})?${END}`,
);
const ASKED = new RegExp(
  `^(?:ask ${OTHER}(?: (?:what (?:it|they) thinks?|for (?:a second|its|an|their) (?:opinion|answer|view)))?(?: ${OF_IT})?|what (?:would|does|will) ${OTHER} (?:say|think)(?: (?:about|of|to|on) (?:this|that|it))?)${END}`,
);
/** "Get a second opinion on whether I should sell the car": the question stands in the wish itself. */
const NAMES_IT = new RegExp(
  `^${VERB}(?:a |another )?second opinion(?: ${FROM})?(?:: ?| (?:on|about|as to|whether) )(\\S.*)$`,
);
/** A person whose opinion is meant: no model stands for one. */
const PERSON = /\bfrom (?:a|an|my|another|someone|somebody|dr)\b/;
const NAMES_OTHER = new RegExp(OTHER);
/** What is tied to a question by "and" is caught only where it says that a model is meant. */
const BEHIND = /^(.{8,}?),? (?:and|then|and then)(?: also)? ((?:get|give|fetch|ask|bring) .+)$/;

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?;]+$/, '')
    .trim();
const bare = (sentence: string): string => plain(sentence).replace(MANNERS, '');
const isWish = (said: string): boolean => OPINION.test(said) || ASKED.test(said);

function standsIn(sentence: string): boolean {
  const said = bare(sentence);
  if (isWish(said)) return true;
  const about = NAMES_IT.exec(said)?.[1];
  if (about !== undefined) return !PERSON.test(about.replace(NAMES_OTHER, ''));
  const tail = BEHIND.exec(plain(sentence))?.[2];
  return tail !== undefined && isWish(tail) && NAMES_OTHER.test(tail);
}

/** Keep the sentence break in 'She said “Yes.” Never mind.' */
const withoutQuote = (quote: string): string => (/[.!?;].$/.test(quote) ? '. ' : ' ');

/** Without code and without what somebody else is quoted with. */
const ownWords = (text: string): string =>
  text
    .replaceAll(/```[\s\S]*?(?:```|$)/g, ' ')
    .replaceAll(/`[^`\n]*`/g, ' ')
    .replaceAll(/^\s*>.*$/gm, ' ')
    .replaceAll(/["“„«][^"“”„«»]*["”“»]/g, withoutQuote)
    // A word's apostrophe neither opens nor closes a quote.
    .replaceAll(/(?<!\w)['‘](?:[^'‘’]|(?<=\w)['’](?=\w))*['’](?!\w)/g, withoutQuote);

const BACK: ReadonlySet<string> = new Set<string>([
  ...STOP_WORDS,
  ...['never mind', 'nevermind', 'undo', 'undo it', 'undo that', 'forget it', 'leave it'],
  ...['stop the second opinion', 'cancel the second opinion', 'no second opinion'],
]);
/** The longest text that is looked at as a withdrawal. */
const BACK_LENGTH = 60;
const isBack = (text: string): boolean =>
  text.length <= BACK_LENGTH &&
  BACK.has(
    plain(text)
      // An emoji can hold invisible characters beside its symbol.
      .replaceAll(/[\p{P}\p{S}\p{Cf}\p{Variation_Selector}]/gu, '')
      .replaceAll(/\s+/g, ' ')
      .trim()
      .replace(/^please /, '')
      .replace(/ please$/, ''),
  );

/** Only a whole message can stop a second opinion already in progress. */
export const takesBack = (text: string): boolean => isBack(text) && ownWords(text) === text;

/** Whether these words are a withdrawal, alone or with the lines from `next` on: a short one may wrap. */
function isBackWith(words: string, lines: readonly string[], next: number): boolean {
  let span = words;
  for (let i = next; span.length <= BACK_LENGTH; i++) {
    if (isBack(span)) return true;
    if (i >= lines.length) return false;
    span += ' ' + (lines[i] ?? '');
  }
  return false;
}

/** Whether a withdrawal that began on an earlier line runs through this one: "cancel the / second opinion". */
function endsBack(lines: readonly string[], at: number): boolean {
  let span = lines[at] ?? '';
  for (let i = at - 1; i >= 0 && span.length <= BACK_LENGTH; i--) {
    span = (lines[i] ?? '') + ' ' + span;
    if (isBackWith(span, lines, at + 1)) return true;
  }
  return false;
}

/** A withdrawal in a sentence can undo a wish earlier in this message or in the question it steers. */
export function lastWish(text: string): Wish | 'back' {
  if (text.length <= 200 && !text.trim().includes('\n') && isWish(bare(text))) return 'alone';
  const own = ownWords(text);
  for (const sentence of own.split(/(?<=[.!?;])\s+/).reverse()) {
    const lines = sentence.split(/\n+/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i] ?? '';
      if (isBackWith(line, lines, i + 1)) return 'back';
      // The end of a wrapped withdrawal can read like a request of its own.
      if (standsIn(line)) return endsBack(lines, i) ? 'back' : 'inside';
    }
  }
  return null;
}

export function wantsSecond(text: string): Wish {
  const wish = lastWish(text);
  return wish === 'back' ? null : wish;
}
