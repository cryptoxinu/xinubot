/** What the owner's own words say about how hard the work is. */
export type AskSize = 'quick' | 'light' | 'plain' | 'hard' | 'careful';
/**
 * What the work is, for a bot that is to take a small model for small things (R-736). `routine`: one plain thing to do
 * with a text, or to look up. Of the others only an able model is good enough.
 */
export type AskTask = 'routine' | 'code' | 'review' | 'stakes';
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
  task?: AskTask;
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

/** It begins with one thing to do that takes no thought. */
const ROUTINE =
  /^(?:please |can you |could you |would you )?(?:summari[sz]e|sum up|shorten|extract|pull out|list|format|reformat|convert|translate|proofread|spell ?check|fix the (?:spelling|grammar|typos)|sort|categori[sz]e|classify|label|tag|triage|look up|count|rename)\b/;
const CODE =
  /\b(?:fix|write|build|implement|debug|refactor|add|port|migrate|optimi[sz]e|design|change)\b[^.?!\n]{0,80}\b(?:code|bugs?|crash(?:es)?|functions?|class|tests?|scripts?|api|endpoint|database|schema|query|regex|typescript|javascript|python|swift|rust|sql)\b/;
const REVIEW =
  /\b(?:security|code) (?:review|audit)\b|\b(?:review|audit)\b[^.?!\n]{0,80}\b(?:code|changes?|design|architecture|security|contract)\b|\bthreat model\b|\bvulnerabilit(?:y|ies)\b/;
/** Where a wrong answer costs health, money or a right. */
const STAKES =
  /\b(?:contract|lease|lawsuit|legal|lawyer|tax(?:es)?|diagnos(?:is|ed|e)|symptoms?|medications?|dos(?:e|age)|surgery|mortgage|invest(?:ment|ments|ing)?|pension|visa|immigration)\b/;
const taskOf = (said: string): AskTask | undefined => {
  if (REVIEW.test(said)) return 'review';
  if (STAKES.test(said)) return 'stakes';
  if (CODE.test(said)) return 'code';
  return ROUTINE.test(said) ? 'routine' : undefined;
};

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
  const task = taskOf(said);
  return {
    ...{ size: sizeOf(), isShort: text.trim().length <= SHORT && !text.includes('\n') },
    ...(model === undefined ? {} : { model }),
    ...(task === undefined ? {} : { task }),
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
  // One plain thing among others makes none of them plain.
  const task =
    asks.find((a) => a.task !== undefined && a.task !== 'routine')?.task ??
    (asks.every((a) => a.task === 'routine') ? 'routine' : undefined);
  return {
    ...{ size, isShort: false },
    ...(model === undefined ? {} : { model }),
    ...(task === undefined ? {} : { task }),
  };
}
