import { sentencesOf } from '../../memory/pass/own-words.ts';
import * as cue from '../route/cues.ts';
import { type KnownTask, addressedTo, escaped, forOnce, namedTask, tasksAt } from '../route/read.ts';
import { spokenPlainly } from '../route/spoken.ts';
import { isSmallTalk } from '../route/sure.ts';
import type { Home } from '../schema/types.ts';
import { pointsAtWork } from './undoing.ts';

/*
 * What the owner's own words say of a teaching: that it is one, what it is for, and that it holds from now on. The model
 * that answers may have read a page, so what it takes a sentence for proves none of the three. Where one is missing the
 * owner is asked, whatever the model says (R-700). What is all there is done at once, also after a page (R-709).
 */

/** "I have never been there", "as always", "whenever you are ready": a lasting word in what holds for no other time. */
const OF_NO_RULE = cue.any(
  "(?:i|we|he|she|they|it|you)(?:'ve|'d| have| has| had| was| were) (?:never|always)",
  '(?:as|like) (?:always|ever)|(?:almost|nearly|not) always|never ?mind|wie immer|immer noch|como siempre|comme toujours',
  "whenever you(?:'re| are)? (?:ready|done|free|can|like|want|have (?:time|a (?:moment|minute)))",
  "whenever (?:it|that)(?:'s| is)? (?:suits|works|convenient|easiest|ready|possible)",
);
const LASTING = cue.any(
  'always|never|whenever|every ?time|each time|any ?time (?:i|we|you|someone|somebody|there)|ever again|at all times',
  'from (?:now|here|today|this day|then) on(?:wards?)?|from now|(?:as of|starting) (?:now|today)|in (?:the )?future|going forward|moving forward|henceforth',
  'by default|as a rule|on principle|permanently|for good|under no circumstances|no matter what|without exception|make (?:it|that|this) a (?:rule|habit)|(?:keep|kept|stick|stuck) to (?:this|that)',
  'in (?:every|each|all)(?: single| of)?(?: your| the| my)? (?:answers?|repl(?:y|ies)|responses?|messages?|cases?)',
  'immer|nie|niemals|nicht mehr|jedes ?mal|ab (?:jetzt|heute|sofort)|von jetzt an|in zukunft|künftig|zukünftig|grundsätzlich',
  'siempre|nunca|jamás|cada vez|a partir de ahora|de ahora en adelante|en el futuro|por defecto',
  "toujours|jamais|chaque fois|désormais|dorénavant|à partir de maintenant|à l'avenir|par défaut",
);
/** "Not Hertz any more", and not "do you have any more of these". */
const NO_MORE = /(?<!\p{L})(?:not|no|never|\p{L}+n't|stop)(?!\p{L}).* any ?more(?=$|[,;:.])/u;
const THIS_ONCE = cue.any(
  '(?:just |only )?(?:this|the) once|(?:just|only) (?:this|one) time|this time|(?:just|only) (?:today|tonight|now)',
  'for (?:now|today|tonight|once|the moment|this (?:one|time|trip|answer|message))|dieses mal|diesmal|esta vez|cette fois',
);
/** Something that was taught holds no longer. */
const RELEASES =
  /(?<!\p{L})(?:(?:drop|forget|remove|delete|lift|cancel|undo|scrap|lose) (?:the |that |this |my |your )?(?:\p{L}+ ){0,3}?rules?|no longer matters?|doesn't matter any ?more|(?:is|are) (?:fine|ok|okay|allowed) (?:again|now|after all)|you (?:can|may) (?:\p{L}+ ){1,6}again|don't have to .* any ?more)(?!\p{L})/u;
/** "The answers" and "your messages" are more than this one answer. "The replies from the garages" are not the bot's. */
const HOW = `(?:${[
  ...[
    'short',
    'shorter',
    'long',
    'longer',
    'brief',
    'concise',
    'simple',
    'plain',
    'formal',
    'informal',
    'polite',
  ],
  ...['friendly', 'direct', 'honest', 'detailed', 'crisp', 'casual', 'to the point'],
].join('|')})`;
const OWN_MANNER = cue.any(
  `(?:keep|make) (?:all )?(?:the answers|your (?:answers|replies|responses|messages|sentences|tone|style|wording|language))(?: a (?:bit|little))?(?: more| very)? ${HOW}`,
  `(?:prefer|like|love) (?:more |very )?${HOW} (?:answers|replies|responses)`,
  `${HOW} (?:answers|replies|responses) (?:are|work|suit)`,
  'your (?:answers|replies|responses|messages|sentences|tone|style|wording|language) (?:should|must|have to|has to|need to|needs to)',
  '(?:bullets|bullet points|emojis|smileys|tables|headings|abbreviations) (?:are|work) (?:not |always )?(?:fine|ok|okay|good|great|welcome|allowed)',
);
/** "Whenever ...", "when I ask for ...": the time to do it is part of the words. */
const EACH_TIME = cue.any(
  'whenever|every ?time|each time|any ?time (?:i|we|you|someone|somebody|there)|immer wenn|jedes ?mal,? wenn|cada vez que|siempre que|chaque fois que',
);
const ONE_MOMENT = /(?<!\p{L})(?:once|as soon as|the moment|sobald)(?!\p{L})/gu;
const TAUGHT_AS = cue.any(
  '(?:as|into) (?:a|an|my|your) (?:new )?(?:task|routine|procedure|process|workflow|skill|habit)',
  "learn (?:this|how|to|the following)|(?:teach|train) you|(?:i want|i need|i'd like|i would like) you to learn",
  '(?:keep|kept|stick|stuck) to (?:this|that)',
);
/**
 * "This is how I want my invoices done: ...": a way for all of them. "This is how I want it" can be praise of what was
 * just shown, and so it proves nothing.
 */
const SHOWS_HOW = cue.any(
  "(?:this|here)(?: is|'s)(?: exactly| basically)? (?:how|the way) (?:i|we)(?:'d| would| always| usually| normally| really)? (?:want|like|need|prefer|expect) (?!(?:it|this|that|these|those|them)(?!\\p{L}))[^:;,.]{2,60} (?:done|handled|made|sorted|filed|written|prepared|booked|planned|checked)",
  "(?:this|here)(?: is|'s)(?: exactly| basically)? (?:how|the way) (?:i|we)(?: always| usually| normally)? (?:do|handle|sort|file|write|prepare|book|plan|check) (?:my|our)",
);
/** Of work that is over: to keep it, or to do it so the next time. "Do it again" is one more time. */
const KEEPS_IT = cue.any(
  'save|keep|store|remember|memori[sz]e|learn|record|note|next time|for later|for the future',
);
const FORGETS_ONE = /^(?:forget|unlearn|vergiss|olvida|oublie)(?: about)? [^,;:]{1,60}$/u;
/** Beside a word for a task or a rule: that it is to go, and not that it is spoken of. */
const TAKES_AWAY = cue.any(
  'forget|unlearn|drop|remove|delete|cancel|call off|scrap|lose|stop|undo|lift|get rid of|take (?:out|away|back)|no longer|any ?more',
  'vergiss|lösch\\p{L}*|entfern\\p{L}*|streich\\p{L}*|olvida|borra|elimina|quita|oublie\\p{L}*|supprime\\p{L}*|enlève\\p{L}*',
);

/** "Never cancel a booking", "don't forget the rule": what is to stay, or a rule of its own. */
const IS_TO_STAY = cue.any(
  "(?:never|don't|do not|not to|nicht|nunca)(?: ever)? (?:forget|unlearn|drop|remove|delete|cancel|call off|scrap|lose|stop|undo|lift)",
);
const A_RULE = cue.any('rules?|regeln?|reglas?|règles?');

/** "Fares on Farefinch too.", "also the trains": one thing more. "Too slow" is none. */
const ADDS = /^(?:and )?also \p{L}|,? (?:too|as well)$/u;
/** "Then one pick.": what comes after it. */
const COMES_AFTER = /^(?:and )?(?:then|after that|afterwards|finally|at the end),? \p{L}/u;
/** What is to be done, what is so and what somebody is or wants: with any of these it can be an errand or a remark. */
const SAYS_MORE = [
  ...[cue.DO, cue.STARTS_DO, cue.DO_SOMETHING, cue.TOLD, cue.WANTS_HAVE, cue.WANTS_SHOWN],
  ...[cue.IS_SO, cue.OF_THE_WORLD, cue.NEGATED, cue.SCHEDULE, cue.MANNER],
];

const plainOf = (words: string): string => spokenPlainly(words).replace(new RegExp(OF_NO_RULE, 'gu'), ' ');
const lasts = (plain: string): boolean =>
  (LASTING.test(plain) || NO_MORE.test(plain)) && !THIS_ONCE.test(plain);
const isOfTheAnswers = (plain: string): boolean => OWN_MANNER.test(plain) && !forOnce(plain);

const releases = (plain: string): boolean => RELEASES.test(plain.replace(new RegExp(IS_TO_STAY, 'gu'), ' '));
/** Whether the words say that something is to go. */
export const takesAway = (words: string): boolean =>
  TAKES_AWAY.test(spokenPlainly(words).replace(new RegExp(IS_TO_STAY, 'gu'), ' '));
/** Whether they say that a rule is to go, and do not only speak of what a rule is about. */
export const takesRuleAway = (words: string): boolean =>
  releases(plainOf(words)) || (takesAway(words) && A_RULE.test(spokenPlainly(words)));

/** Whether a sentence speaks of this task as the thing to change: "in the van hire", "add X to the van hire". */
function isPutTo(plain: string, task: KnownTask): boolean {
  const names = [task.title.toLowerCase(), task.name.replaceAll('-', ' '), task.name]
    .filter((x) => x !== '')
    .map(escaped);
  const its = `(?:the |my |your |this )?(?:${names.join('|')})(?!\\p{L})`;
  return (
    (cue.LESS_OR_MORE.test(plain) && new RegExp(` (?:to|from|in|out of|off) ${its}`, 'u').test(plain)) ||
    new RegExp(`^${its}(?: (?:task|search))? (?:should|must|has to|needs to|may|can) `, 'u').test(plain)
  );
}
function changesTask(plain: string, name: string, o: About): boolean {
  const task = o.tasks.find((x) => x.name === name);
  if (task === undefined) return false;
  const holds = lasts(plain) || releases(plain);
  if (namedTask(plain, o.tasks) === name) return holds || (isPutTo(plain, task) && !forOnce(plain));
  if (tasksAt(plain, [task]).length > 0) return holds || (FORGETS_ONE.test(plain) && !forOnce(plain));
  // Nothing in the words names it. Code took them for the task that was spoken of last, before any model did.
  return holds && o.read === name;
}
function makesTask(words: string, plain: string): boolean {
  if (pointsAtWork(words)) return lasts(plain) || KEEPS_IT.test(plain);
  if (THIS_ONCE.test(plain)) return false;
  if (EACH_TIME.test(plain) || TAUGHT_AS.test(plain) || cue.MEANS.test(plain)) return true;
  if (SHOWS_HOW.test(plain)) return !forOnce(plain);
  const said = plain.replace(ONE_MOMENT, ' ');
  if (cue.ASKING.test(said) || cue.ASKED_SOMEHOW.test(said)) return !forOnce(said) || lasts(plain);
  return cue.WANTING.test(said) && !forOnce(said);
}

/**
 * Whether the whole message only adds to what was taught right before it. It has no word of doing, so it is no errand, and
 * there is nothing else that it could add to.
 */
function goesOnWith(message: string): boolean {
  const said = sentencesOf(message)
    .filter((s) => !isSmallTalk(s.text))
    .map((s) => ({ text: s.text, plain: plainOf(s.text) }));
  const isMore = ({ text, plain }: (typeof said)[number]): boolean =>
    (ADDS.test(plain) || COMES_AFTER.test(plain)) &&
    !text.includes('?') &&
    !THIS_ONCE.test(plain) &&
    !forOnce(plain) &&
    !SAYS_MORE.some((c) => c.test(plain));
  return said.some((s) => ADDS.test(s.plain)) && said.every(isMore);
}

/** What is known beside the words. */
export interface About {
  /** The whole message: "Change Van hire: ..." says of which task all of it is. */
  message: string;
  tasks: readonly KnownTask[];
  /** The task for which code itself took the words. */
  read?: string | undefined;
  /** The task that the answer right before this message has learnt or changed. */
  taught?: string | undefined;
}
/** Whether the owner's words alone say that they teach this, and for good. */
export function isEvident(words: string, to: { home: Home; task?: string }, o: About): boolean {
  const said = sentencesOf(words)
    .filter((s) => !isSmallTalk(s.text))
    .map((s) => ({ text: s.text, plain: plainOf(s.text) }));
  if (said.length === 0) return false;
  const isMore = to.task !== undefined && to.task === o.taught && to.task === o.read && goesOnWith(o.message);
  switch (to.home) {
    case 'task':
      return isMore || said.some((s) => makesTask(s.text, s.plain));
    case 'task_rule': {
      const { task } = to;
      if (task === undefined || addressedTo(o.message, o.tasks)?.task === task) return true;
      return isMore || said.every((s) => changesTask(s.plain, task, o));
    }
    case 'bot_rule':
      return said.every((s) => lasts(s.plain) || isOfTheAnswers(s.plain));
    case 'all_bots_rule':
      return (
        cue.ALL_BOTS.test(plainOf(words)) && said.every((s) => lasts(s.plain) || isOfTheAnswers(s.plain))
      );
    // They have an owner of their own, which looks at the words itself.
    case 'memory':
    case 'vault':
    case 'routine':
      return true;
  }
}
