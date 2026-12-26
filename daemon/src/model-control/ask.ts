/** What the owner's own words say about how hard the work is. */
export type AskSize = 'quick' | 'light' | 'plain' | 'hard' | 'careful';
export interface Ask {
  /**
   * `quick` and `careful`: they said so themselves. `light`: a greeting, a sum, one word to translate. `hard`: several
   * things in a list, or a word for hard work.
   */
  size: AskSize;
  /** So short that it can only go on with what was said before. */
  isShort: boolean;
  /** The words with which they named a model for this message. */
  model?: string;
}

/** So much of the beginning and of the end of a message is read; what stands between is mostly pasted. */
const EDGE = 300;
const SHORT = 120;

/** Without code and without what somebody else is quoted with. */
const ownWords = (text: string): string =>
  text
    .replaceAll(/```[\s\S]*?(?:```|$)/g, ' ')
    .replaceAll(/`[^`\n]*`/g, ' ')
    .replaceAll(/^\s*>.*$/gm, ' ')
    .replaceAll(/["“„«][^"“”„«»\n]{12,}["”“»]/g, ' ');
const edges = (text: string): string =>
  text.length <= 2 * EDGE ? text : `${text.slice(0, EDGE)}\n${text.slice(-EDGE)}`;

const CAREFUL =
  /\b(?:think (?:hard|harder|carefully|deeply|it through)|take your time|be (?:very )?(?:careful|thorough)|as well as you can|do your best)\b/;
const QUICK =
  /\b(?:quick (?:question|one)|quickly|just (?:quickly|briefly)|real quick|in (?:one|a) (?:word|sentence)|short answer)\b/;
const HARD =
  /\b(?:compare|contrast|analy[sz]e|analysis|debug|refactor|review|evaluate|weigh up|pros and cons|trade-?offs?|strategy|architect(?:ure)?|prove|proof|derive|root cause|step by step|(?:make|write|draw up|draft|need|give me) (?:me )?(?:a |an |the )?(?:\w+ ){0,2}(?:plan|report|proposal|contract|essay)|plan (?:my|our|the|a|out))\b/;

const GREETING =
  /^(?:hi|hey|hello|yo|good (?:morning|evening|afternoon|night)|thanks?(?: you)?(?: (?:so much|a lot|very much))?|thx|cheers|great|perfect|nice|cool|ok(?:ay)?|got it|bye|see you|how are you(?: doing)?(?: today)?)(?:[ ,]+(?:there|you|again|then|bot|everyone))?[\s.!?,👍🙏😊]*$/u;
/** Digits with signs between them, in words around it or alone. */
const SUM =
  /^(?:what(?:'s| is| are)? |how much is |calculate |compute )?[\s(]*-?\d[\d.,]*%?(?:\s*(?:[-+*/x×÷^]|plus|minus|times|divided by|of|% of)\s*\(?-?\d[\d.,]*%?\)?)+[\s=?.!]*$/;
const TIME =
  /^(?:what(?:'s| is)? (?:the )?(?:time|date|day)(?: is it)?(?: (?:now|today|in [\p{L} ]{2,30}))?|what day is (?:it|today))[\s?.!]*$/u;
const ONE_WORD =
  /^(?:(?:how do (?:you|i) say|translate) ["'“]?[\p{L}' -]{1,40}["'”]? (?:in|to|into) \p{L}{3,20}|what does ["'“]?[\p{L}'-]{1,30}["'”]? mean|(?:spell|define) ["'“]?[\p{L}'-]{1,30}["'”]?)[\s?.!]*$/u;

const isLight = (said: string): boolean => [GREETING, SUM, TIME, ONE_WORD].some((r) => r.test(said));
const items = (said: string): number => (said.match(/^\s*(?:[-*•]|\d{1,2}[.)])\s+\S/gm) ?? []).length;

/** `use opus for this`, at the beginning or the end of a sentence. The name is checked against the models later. */
const FOR_THIS =
  /(?:^|[.!?\n,;:]\s*)(?:please |can you |could you )?(?:use|take|ask|let|with) (?:the )?([a-z0-9][a-z0-9 .+-]{1,39}?) (?:do |answer |write |take |handle )?(?:for |on |with )?(?:this|it)(?: (?:one|time|question|task|message|answer))?(?=[\s,.!?;:]|$)/;

/** Reads what the owner typed or spoke. Whoever calls it leaves out every word of another hand. */
export function readAsk(text: string): Ask {
  const own = ownWords(text);
  const said = edges(own.trim()).toLowerCase().replaceAll('’', "'");
  const model = FOR_THIS.exec(said)?.[1]?.trim();
  const sizeOf = (): AskSize => {
    if (CAREFUL.test(said)) return 'careful';
    if (QUICK.test(said)) return 'quick';
    if (own.trim().length <= SHORT && isLight(said)) return 'light';
    return items(said) >= 3 || HARD.test(said) ? 'hard' : 'plain';
  };
  return {
    ...{ size: sizeOf(), isShort: text.trim().length <= SHORT && !text.includes('\n') },
    ...(model === undefined ? {} : { model }),
  };
}
/** Of a run in which the owner said nothing. */
export const NOTHING_SAID: Ask = { size: 'plain', isShort: false };

const rankOf = (s: AskSize): number => ['light', 'plain', 'hard'].indexOf(s);
/**
 * Of all that waits for one answer. What the owner said last of how they want it counts; else the hardest of it, so that
 * a "thanks" behind a question does not make the question small.
 */
export function askOf(messages: readonly string[]): Ask {
  const asks = messages.map(readAsk);
  const [only] = asks;
  if (only === undefined) return NOTHING_SAID;
  if (asks.length === 1) return only;
  const said = asks.findLast((a) => a.size === 'careful' || a.size === 'quick');
  const size =
    said?.size ?? asks.map((a) => a.size).reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a), only.size);
  const model = asks.findLast((a) => a.model !== undefined)?.model;
  return { size, isShort: false, ...(model === undefined ? {} : { model }) };
}
