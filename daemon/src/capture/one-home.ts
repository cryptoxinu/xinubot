import { phrasesIn } from '../memory/pass/phrases.ts';

/** Classes of what is kept elsewhere: a task, a standing word, what is to be forgotten or remembered (R-509). */
const ELSEWHERE: ReadonlySet<string> = new Set([
  'task',
  'standing',
  'forget',
  'fact',
  'only_you',
  'everyone',
]);
/** For the wiki: "add this to the wiki", "start a page on". */
const WIKI =
  /(?<!\p{L})(?:wiki|(?:start|make|add|create) (?:a|the|this) (?:wiki )?page|is also called)(?!\p{L})/iu;
export const hasOtherHome = (words: string): boolean =>
  WIKI.test(words) || phrasesIn(words, { answersBot: false }).some((p) => ELSEWHERE.has(p.class));
