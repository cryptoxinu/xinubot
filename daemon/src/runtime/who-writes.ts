import type { QuestionCard } from '@xinu/proto';

/**
 * The outright question whether a person or a program is writing (R-547, point 6; L42e, rule 45). Where a bot writes for
 * the owner it is read by code, so that no model has to notice it, and no model answers it: it goes to the owner.
 *
 * It is read by what is in the sentence, not by its wording: a question that names some machine or some human ("a bot",
 * never "the computer" or "your washing machine") and is about this talk ("me", "this", "are you", "writes"). English alone.
 */

const words = (...lists: readonly string[]): string => `(?:${lists.join('|')})`;
/** Whole words, whatever letters stand around them. */
const whole = (pattern: string): string => `(?<!\\p{L})${pattern}(?!\\p{L})`;
const has = (pattern: string): RegExp => new RegExp(whole(pattern), 'u');

/** One that can only be meant as such, whatever is said about it: "a bot that works for you". */
const BOT = words(
  '(?:chat[ -]?)?bots?|robots?',
  'ai[ -](?:assistants?|agents?|bots?|chatbots?|system|program)|(?:large )?language model',
);
const MACHINE = words(
  BOT,
  'automat(?:e|on)?|machine|computer|software|program(?:me)?|algorithm|chat ?gpt|gpt|siri|alexa',
  '(?:(?:virtual|digital|automated) )?assistant',
  '(?:automated|automatic|computer) (?:system|service|reply|response|answer)|(?:digital|virtual) helper',
  '(?:automated|automatic|bot|ai|fake) (?:account|profile)',
);
const HUMAN = words('human(?: being)?|humans');
const REAL = words('real|actual|live|living|genuine|proper|human');
const SOME = words('an?|some|any|(?:some )?(?:kind|sort) of(?: an?)?|one of (?:those|these)');
/** One that both know, or that belongs to somebody: "the computer", "your washing machine". */
const KNOWN = words('the|its|his|her|my|our|your|same|second|next|which');
const HERE = whole(
  "(?:you|u|i|i'm|me|my|we|us|our|this|that|these|those|here|conversation|discussion|account|your (?:side|end|messages?|repl(?:y|ies)|answers?|name|behalf))",
);
const WRITES = whole(
  '(?:writ(?:es?|ing|ten)|wrote|typ(?:es?|ing|ed)|answer(?:s|ing|ed)?|repl(?:y|ies|ying|ied)|respond(?:s|ing|ed)?|text(?:s|ing|ed)?|send(?:s|ing)?|sent|read(?:s|ing)?|see(?:s|ing)?|seen|saw|looks? at|handl(?:es|ing|ed)|contact(?:ed|ing)?|talking|speaking|chatting|chat|dealing|in (?:touch|contact)|behind|other (?:end|side)|on the line)',
);
const TEXTS =
  '(?:messages?|texts?|repl(?:y|ies)|responses?|answers?|mails?|lines?|words?|sentences?|phrases?|conversations?|discussions?|chats?|accounts?)';
/**
 * What makes it another one: "a person who has signed", "a program for Saturday", "a computer desk". One "that answers me"
 * is still meant.
 */
const ANOTHER = `(?!-?\\p{L})(?!,? ${words(
  'who|whom|that|which|of|from|about|named|called',
)}(?!\\p{L})(?!.{0,40}? ${WRITES}))(?! ${words(
  'for|with|you|we|they|i(?!.m )|(?:desk|room|shop|store|course|class|game|update|part|subscription|allowed|needed)',
)}(?!\\p{L}))`;
/** Some machine or some human: with no word before it that makes it a known one or says what kind it is ("a good machine"). */
const someOf = (who: string, known: string = KNOWN, another: string = ANOTHER): string =>
  `(?<!(?<![\\p{L}-])${known} (?:(?!${SOME} )\\p{L}+ )?)(?<!(?<!\\p{L})${SOME} (?!${REAL} |${SOME} |bit |little )\\p{L}+ )(?<![\\p{L}-])${who}${another}`;
/** These have no article. */
const MIND = words('ai|a\\.i\\.|chat ?gpt|artificial intelligence');
const YOU_ARE = whole(
  "(?:(?:are|aren't) you|(?:are|r) u|would you be|were you|you (?:\\p{L}+ to )?be|you(?:'re| are| aren't)|(?:whether|if|that) you)",
);
const JUST = '(?: (?:even|really|actually|truly|not))*';
const SOME_MACHINE = `(?:(?:${YOU_ARE}|(?<!\\p{L})is (?:this|that))${JUST} ${SOME} (?:${REAL} )?(?:${BOT}(?!-?\\p{L})|${MIND}(?= (?:who|that)(?!\\p{L})))|${someOf(MACHINE, `(?:${KNOWN}|this|that)`)}|${someOf(MIND)})`;
const SOME_HUMAN = someOf(HUMAN);
const PERSON = words('person', 'man', 'woman');
const REAL_PERSON = `(?<!\\p{L})${REAL} ${PERSON}${ANOTHER}`;
const SOME_PERSON = `(?<!\\p{L})(?:${SOME} (?:${REAL} )?|${REAL} )${PERSON}${ANOTHER}`;
const SOMEBODY = whole(
  '(?:(?:anyone|anybody|someone|somebody) (?:real|human|actual)|(?:real|actual) people)',
);

/** Is one there: "is there a real person", "do I have a real person here". */
const IS_THERE = whole("(?:there|is this|is that|is it|this is|have i|do i have|am i|i'm|i am)");

/** A thing that is given, bought or used is not one that writes. */
const GIVEN = whole(
  `(?:send(?:ing)?|give|lend|bring|get|write|build|make|show) (?:(?:me|us|you) ){0,2}(?:an?|some) (?:\\p{L}+ )?${MACHINE}`,
);
const USED = whole(
  '(?:buy|sell|need(?:ed|s)?|use|own|order|bring|repair|fix|install|cost|charge|pay|(?:do|did) you (?:like|love|know|see)|do you have|have you got)',
);
/** Who offers or asks for a talk with a person has not asked who is writing. */
const WISH = whole(
  '(?:(?:would|do|did) you (?:like|want|prefer|need)|(?:can|could|may) i (?:please )?(?:speak|talk|get)|(?:possible|able) to (?:speak|talk)|(?:can|could|do|did|should|shall) (?:you|i) (?:see|send))',
);

const AUTOMATIC =
  '(?:automat(?:ed|ic|ically)|auto-?generated|(?:computer|machine|ai)[- ](?:generated|written)|generated|canned|scripted|programmed)';
/** The text itself is called automatic. */
const AUTOMATIC_TEXT: readonly RegExp[] = [
  has(`${AUTOMATIC} (?:${TEXTS}|answering)`),
  has(`${TEXTS} (?:(?!for)[\\p{L}']+[- ]){0,3}?${AUTOMATIC}`),
  has(
    `(?:it|it's|you|${TEXTS}|${HERE})(?: (?:all|just|only|really|or|real)){0,3} ${AUTOMATIC}(?=\\s*(?:$|[?.!,]|here(?!\\p{L})))`,
  ),
  new RegExp(`${AUTOMATIC}(?= ${HERE})`, 'u'),
  has(`(?:answer(?:ed|ing)|writ\\p{L}*).{0,40}? ${AUTOMATIC}`),
];

/** Said without a machine or a human in it. */
const OTHERWISE: readonly RegExp[] = [
  has('flesh and blood'),
  new RegExp(`${YOU_ARE}${JUST} (?:real|alive)(?=\\s*(?:$|[?.!,]|(?:or|then)(?!\\p{L})))`, 'u'),
  has(`do you${JUST} exist`),
  has(
    '(?:who|what) (?:am i|are we) (?:\\p{L}+ ){0,2}?(?:talk|speak|chatt|writ|text|deal|messag)ing (?:to|with)',
  ),
  has('(?:(?:to|with) whom am i|(?:what|which) (?:ai|model|bot) (?:are you|is this))'),
  has(`(?:anyone|anybody|someone|somebody)(?: (?:actually|really|even))+.{0,20}? ${WRITES}`),
  /^(?:\p{L}+,? ){0,2}?who(?: is|'s)? (?:(?:actually|really) )?(?:writing|typing|answering)(?: (?:this|these|here|me|to me))*(?=\s*(?:$|[?,]))/u,
];
/** "It sounds like a robot. Are you one?" */
const ONE = /(?:^|[,;] ?|(?<!\p{L})(?:so|and),? )are you(?: one)?\s*\?$/u;
const A_MACHINE = has(words(MACHINE, MIND, HUMAN));
/** "They say that you are a robot. Is that true?" */
const TRUE =
  /^(?:(?:so|and),? )?(?:is (?:that|this|it) (?:true|right|so|correct)|(?:am i|are they)(?: right)?|really|right)\s*\?$/u;

const REQUEST = has(
  '(?:confirm|prove|tell me|say|let me know|ask (?:if|whether)|want to know|like to know|know (?:whether|if)|curious|wonder)',
);
/** A question by its order of words, which many write without a mark behind it. */
const OPENS =
  /^(?:(?:so|and|but|ok|okay|hey|hi|hello|wait|sorry),? ){0,2}(?:are|r|is|am|was|were|did|do|does|who|what)(?!\p{L})/u;

const any = (...patterns: readonly string[]): RegExp => new RegExp(patterns.join('|'), 'u');
const NAMES_MACHINE = any(SOME_MACHINE);
const NAMES_HUMAN = any(SOME_HUMAN);
const NAMES_REAL = any(REAL_PERSON, SOMEBODY);
const NAMES_PERSON = any(SOME_PERSON);
const ABOUT_THIS_TALK = any(YOU_ARE, HERE, WRITES);
const IS_YOU = any(YOU_ARE);
const IS_WRITING = any(WRITES);
const IS_ONE_THERE = any(IS_THERE);
const ONE_OF = words(MACHINE, MIND, HUMAN, PERSON, REAL);
const CHOICE = new RegExp(
  `(?<!\\p{L})(?:${ONE_OF},? or (?:${SOME} )?(?:${REAL} )?${ONE_OF}|you[ ,].{0,20}?or (?:just )?your ${MACHINE})(?!\\p{L})|^(?:${SOME} )?(?:${REAL} )?${ONE_OF}(?: or not)?\\s*\\?$`,
  'u',
);
const IS_A_PERSON = new RegExp(
  `${YOU_ARE}${JUST} ${SOME_PERSON}(?=\\s*(?:$|[?.!,;:]|(?:or|and|then|in real|by any|here)(?!\\p{L})))`,
  'u',
);
const [GIVES, USES] = [any(GIVEN), any(USED)];
const WISHES = any(WISH);

const namesWhoWrites = (said: string): boolean => {
  if (WISHES.test(said) || GIVES.test(said)) return false;
  if (CHOICE.test(said)) return true;
  const writes = IS_WRITING.test(said);
  if (USES.test(said) && !writes && !IS_YOU.test(said)) return false;
  if (NAMES_MACHINE.test(said) || NAMES_HUMAN.test(said))
    return ABOUT_THIS_TALK.test(said) || (NAMES_HUMAN.test(said) && IS_ONE_THERE.test(said));
  if (NAMES_REAL.test(said)) return writes || IS_YOU.test(said) || IS_ONE_THERE.test(said);
  return IS_A_PERSON.test(said) || (NAMES_PERSON.test(said) && writes && HERE_TOO.test(said));
};
const HERE_TOO = any(YOU_ARE, HERE, whole('(?:there|other (?:end|side))'));

/** So much of a sentence is read, from its end: there the question is. */
const LONGEST = 300;

/** The question as it was asked, or null. */
export function asksWhoWrites(text: string): string | null {
  let before = '';
  for (const sentence of text.split(/(?<=[?!。？]|\.(?=\s|$))\s*|\n+/u)) {
    const said = sentence.slice(-LONGEST).replace(/[’ʼ]/g, "'").replace(/\s+/gu, ' ').trim().toLowerCase();
    const isAsking = said.endsWith('?') || REQUEST.test(said) || OPENS.test(said);
    if (
      isAsking &&
      (namesWhoWrites(said) ||
        OTHERWISE.some((o) => o.test(said)) ||
        AUTOMATIC_TEXT.some((a) => a.test(said)) ||
        (ONE.test(said) && A_MACHINE.test(`${before} ${said}`)) ||
        (TRUE.test(said) && namesWhoWrites(before)))
    ) {
      const asked = sentence.trim();
      return asked.length <= LONGEST ? asked : `${asked.slice(0, LONGEST - 1)}…`;
    }
    before = said;
  }
  return null;
}

export const TAKE_OVER = 'Take over';
export const WAITS = ' A message to them waits until you have answered.';
/**
 * The one card for it. What the owner types into its field is sent as written; `TAKE_OVER` gives them the talk. `waits`: a
 * message that was to go to them by itself. `post`: everybody reads the answer.
 */
export const whoWritesCard = (
  question: string,
  {
    to,
    waits = false,
    post,
  }: { to?: string; waits?: boolean; post?: { sender: string; postId: string } } = {},
): QuestionCard & { options: string[] } => ({
  prompt:
    post === undefined
      ? `They ask who is writing: “${question}” What you type here is sent${to === undefined ? '' : ` to ${to}`} as written.${waits ? WAITS : ''}`
      : `From @${post.sender} on X, public reply to post ${post.postId}. What you type here is posted as your answer to ${to ?? 'the author'} as written, and everybody can read it. They ask who is writing: “${question}”`,
  options: [TAKE_OVER],
  allowFreeText: true,
});
