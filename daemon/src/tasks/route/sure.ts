import type { Home } from '../schema/types.ts';
import { meant } from '../teach/words.ts';
import type { Act } from './acts.ts';
import * as cue from './cues.ts';
import type { Around, KnownTask, Reading } from './read.ts';
import { STAND_IN, spokenPlainly } from './spoken.ts';

/*
 * What code may do without asking a model (R-527 to R-529 and the audit of L89a). A form here takes the WHOLE sentence:
 * a word that says it holds for good or the word "task" or "rule", an object that is known, and nothing that is left
 * over. What no form takes is not sure, however clear it looks, and the model that answers decides. So a list here may
 * be short; it may not be loose.
 */

const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
const whole = (form: string): RegExp => new RegExp(`^(?:${form})$`, 'u');
/** The words between a manner of speaking at both ends: "ok", "please", "and", "thanks". */
const OPENING =
  /^(?:(?:please|and|also|so|now|right|alright|all right|listen|oh|one more thing|another thing|note|yes)[ ,:]+)+/u;
const CLOSING = /(?:[ ,]+(?:please|thanks|thank you|thx|ok|okay|alright|will you|got it|deal|understood))+$/u;
export const bare = (sentence: string): string =>
  spokenPlainly(sentence.replace(STAND_IN, 'vaultitem'))
    .replace(OPENING, '')
    .replace(CLOSING, '')
    .replace(/[\s,;:]+$/u, '');

/** Whatever has one of these is no order for good that code can take by itself: a doubt, a moment, somebody's words. */
const DOUBTFUL = cue.any(
  // For now.
  "today|tonight|tomorrow|yesterday|now|right now|currently|at the moment|for the moment|just once|once|only this|this (?:time|one|week|weekend|month|year|morning|evening|afternoon|trip|summer|winter)|next (?:week|month|year|trip|time)|last (?:time|week|month|year|night)|(?:on|by|until|till|before|for) (?:mon|tues|wednes|thurs|fri|satur|sun)day|the other day|earlier|just now|already|ago|so far|still|yet|again and again|for a (?:while|bit|change)|for the time being|temporarily|heute|morgen|gestern|diesmal|jetzt|hoy|mañana|ahora|aujourd'hui|demain|maintenant",
  // Said by others, or of others.
  "says?|said|saying|writes|wrote|written|told|tells|asked|asks|claims?|claimed|according to|mentioned|suggested|suggests|recommends|recommended|reads|quoted?|he|she|he's|she's|they|they're|him|his|hers?|them say|someone|somebody|people|everyone says",
  // A doubt, a wish, a joke, a turn.
  'maybe|perhaps|possibly|probably|i think|i guess|i suppose|i wonder|wonder|not sure|unsure|might|could|would|should i|should we|if you (?:want|like|can|could|think|have time)|kidding|joking|joke|sarcasm|lol|haha|wait|actually|never ?mind|on second thought|scratch that|instead|or not|or something|or so|whatever|by the way|btw|anyway|but|however|though|although|except|unless',
  // It speaks of what a bot does or has done, and does not tell it to.
  "why|how come|what about|how about|what if|you (?:always|never|keep|kept|still|just|already|only|forgot|forget|did|do|don't|didn't|are|were|have|had|get|got|give|gave|say|show|showed|used|use|were|seem)|you're|you've|did you|do you|are you|have you|can you|could you|would you|will you",
);
/** What turns an order for good into one for now, or into no order. A slip of the thumb in it must not hide it. */
const TURNING = (
  'today tonight tomorrow yesterday maybe perhaps while until unless kidding joking instead during whenever later ' +
  'monday tuesday wednesday thursday friday saturday sunday january february march april june july august september ' +
  'october november december morning evening afternoon weekend answer letter wrote somebody according'
).split(' ');
/** One letter too many, too few, wrong, or two in the wrong order. */
function isSlipOf(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const [x, y] = [a.slice(i), b.slice(i)];
  if (x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1)) return true;
  return x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2);
}
/** "Listtoday": no space between them. */
const isStuckTo = (a: string, b: string): boolean =>
  b.length > 4 && a.length > b.length + 1 && (a.startsWith(b) || a.endsWith(b));
const NO_SLIP = /^(?:whenever|answers?|answering|letters?|an|any|end|add|ad|hand|land|sand|band)$/u;
const isSlip = (said: string): boolean =>
  (said.match(/\p{L}{2,}/gu) ?? []).some(
    (w) =>
      !NO_SLIP.test(w) &&
      (isSlipOf(w, 'and') || (w.length > 3 && TURNING.some((t) => isSlipOf(w, t) || isStuckTo(w, t)))),
  );
/** The same for what takes more than one word, however the spaces fell: "fornow", "fo rnow", "or  nto". */
const TURNING_TOGETHER = (
  'fornow ornot orso notnow fortoday justonce onlyonce thistime thisone onlythis forabit forawhile forachange ' +
  'ifyoucan ifyoulike ifyouwant orsomething bytheway'
).split(' ');
const isTurnedTogether = (said: string): boolean => {
  const words = said.match(/\p{L}+/gu) ?? [];
  return words.some((_, at) =>
    [1, 2, 3, 4].some((n) => {
      if (at + n > words.length) return false;
      const joined = words.slice(at, at + n).join('');
      return TURNING_TOGETHER.some((t) => joined.endsWith(t) || isSlipOf(joined, t));
    }),
  );
};
export const isDoubtful = (sentence: string, said: string): boolean =>
  sentence.includes('?') || said === '' || DOUBTFUL.test(said) || isSlip(said) || isTurnedTogether(said);

// -- How a bot works: every word of the sentence is known here

export const LASTS =
  'from now on|from here on|from today on|from this day on|going forward|in future|in the future|always|for good|permanently';
export const LANGUAGE =
  'english|german|spanish|french|italian|portuguese|dutch|polish|turkish|russian|arabic|swedish|danish|norwegian|finnish|greek|czech|hungarian|romanian|ukrainian|hebrew|hindi|japanese|korean|chinese';
export const SPEAK = '(?:answer|reply|respond|write|speak|talk)(?: to)?(?: me)?(?: back)?(?: only)?';
const STYLE = `(?:${LANGUAGE}|plain (?:english|words|language)|simple (?:words|language|terms)|(?:full|short|complete) sentences|one sentence|two sentences|three sentences)`;
const BRIEF =
  '(?:very |more )?(?:short|brief|concise|simple|polite|formal|informal|direct|friendly|honest|plain|to the point)';
const SIGNS =
  '(?:emojis?|smileys?|bullet points?|bullets|exclamation (?:marks|points)|slang|jargon|abbreviations|capital letters|markdown|headings)';
const MANNER = [
  `${SPEAK} in ${STYLE}`,
  `${SPEAK} (?:briefly|shortly|politely|honestly|plainly|formally|informally|in brief)`,
  `keep (?:all )?your (?:answers|replies|messages|responses) ${BRIEF}`,
  `be ${BRIEF}(?: (?:with|to) me)?(?: in your (?:answers|replies|messages))?`,
];
const NEVER_MANNER = [
  `use (?:any )?${SIGNS}`,
  `${SPEAK} in ${LANGUAGE}`,
  `(?:write|send)(?: me)? (?:any )?${SIGNS}`,
];
/** Said beside a task these can be of the task as well as of the bot. */
const EITHER = /bullet|heading|markdown|abbreviation|capital/u;
const A_MANNER = whole(
  [
    ...MANNER.map((m) => `(?:(?:${LASTS}),? )+(?:always )?${m}`),
    ...MANNER.map((m) => `${m},? (?:${LASTS})`),
    ...NEVER_MANNER.map(
      (m) =>
        `(?:(?:from now on|going forward|in future|in the future),? )?(?:never|don't ever|do not ever) (?:ever )?${m}(?: (?:again|from now on))?`,
    ),
    ...NEVER_MANNER.map(
      (m) => `(?:from now on|going forward|in future|in the future),? (?:don't|do not) ${m}(?: again)?`,
    ),
    `(?:(?:from now on|going forward|in future|in the future),? )?(?:no more|stop using) ${SIGNS}(?:,? (?:from now on|ever|ever again|for good))`,
    `(?:from now on|going forward|in future|in the future),? (?:no more|no|stop using) ${SIGNS}`,
  ].join('|'),
);
export const TO_ALL =
  /^(?:all of you(?: bots)?|every one of you|each of you|all (?:my |the )?bots|every bot)[,:]? (?:(?:should|must|has to|have to) )?/u;

function ofManner(said: string, around: Around): Reading | null {
  const to = TO_ALL.exec(said);
  const rest = to === null ? said : said.slice(to[0].length);
  if (!A_MANNER.test(rest)) return null;
  if (to !== null) return { home: 'all_bots_rule', sure: true };
  return around.recent != null && EITHER.test(rest) ? null : { home: 'bot_rule', sure: true };
}

// -- A task

/** What a job begins with. A word that also says how a bot talks ("tell", "write", "answer") is none of them. */
const WORK =
  '(?:check(?! in )|look (?:at|in|on|up|through|for|over|into)|search|open|compare|gather|collect|log in(?:to)?|pull|fetch|visit|browse|consult|query|download|translate|convert|calculate|sum up|add up|sort)';
/** What is no name of a job. */
const NO_JOB =
  /^(?:(?:for|about|a|an|the|my|your|any|some|you) )*(?:something|anything|everything|things?|stuff|it|this|that|these|those|them|help|questions?|advice|opinion|favou?r|more|less|time|thanks|yes|no|why|how|what|whatever|silence|quiet|patience|forgiveness|permission|money|the bill)(?: .*)?$/u;
const MOMENT = '(?:whenever|every time|everytime|each time|any ?time)(?: that)? i';
const TEACHES = new RegExp(
  `^(?:(?:from now on|in future|in the future|going forward),? )?${MOMENT} (?:ask(?: you)? (?:for|about|to)|request|say) ([^,:;]{2,80}?)(?:, |: )(?:then |first |please |always )*(${WORK}(?![\\p{L}\\p{N}'-]).{3,})$`,
  'u',
);
/**
 * What something is done with: "the shared calendar", "Hertz with the company code". An article and at most two words,
 * and more only behind a little word, so that whatever else is said there, also with a slip in it, breaks the form.
 */
const WORD =
  "(?!(?:the|a|an|my|your|our|this|that|these|those|all|and|or|not|no|just|it|them|me|you|i|we|for|in|if|when|while|until|as|than|so|book|call|cancel|send|pay|buy|order|tell|show|find|give|get|make|write|is|was|are|were|has|had|please|time|closed|broken|full|gone|late)(?![\\p{L}]))[\\p{L}\\p{N}][\\p{L}\\p{N}.&'’-]*";
const NOUN = `(?:the |a |an |my |all |both |their )?${WORD}(?: ${WORD})?`;
const OBJECT = `${NOUN}(?: (?:at|on|with|by|from|to|into|of) ${NOUN})*`;
const PLACED = `${NOUN}(?: (?:at|on|with|of) ${NOUN})*`;
const STEP = whole(
  `(?:(?:also|then|first|finally|always|please) )*(?:${WORK} (?:for )?(?:${OBJECT}|them(?: (?:by|with) ${NOUN})?)|(?:never|only|leave out|skip) ${OBJECT})`,
);
/**
 * "And the cellar list", "also the rental costs at Hertz": one more thing to look at. Not "and all my sister", which is
 * "and call my sister" with a letter lost.
 */
const MORE = whole(
  `(?:and |also |and also )(?!all |both )(?:(?:the |my )${PLACED}|${PLACED} (?:at|on|with|of) ${NOUN})`,
);
/** Whether what a job does is nothing but steps, places and what is left out: each of its parts has to be one. */
const isAllSteps = (does: string, sentence: string): boolean =>
  does
    .split(/[,;:]|(?= and )/u)
    .map((x) => x.trim())
    .filter((x) => x !== '')
    .every((part) => {
      const alone = part.replace(/^and /u, '');
      return STEP.test(alone) || MORE.test(part) || isName(alone, sentence);
    });
/** "Kestrel", in the capitals that the owner wrote: a place by itself. */
const isName = (part: string, sentence: string): boolean => {
  const at = sentence.toLowerCase().lastIndexOf(part);
  return (
    at >= 0 &&
    /^\p{Lu}[\p{L}\p{N}.&'-]*(?: \p{Lu}[\p{L}\p{N}.&'-]*)?$/u.test(sentence.slice(at, at + part.length))
  );
};

function ofTask(sentence: string, said: string, around: Around): Reading | null {
  const m = TEACHES.exec(said);
  if (m === null) return null;
  const [, about = '', does = ''] = m;
  const isWord = /(?:whenever|every ?time|each time|any ?time)(?: that)? i say /u.test(said);
  if (isWord && !/["“”„'‘]/u.test(sentence.replace(/\p{L}['’]\p{L}/gu, ''))) return null;
  if (NO_JOB.test(about) || about.split(' ').length > 9 || /(?<![\p{L}])you(?![\p{L}])/u.test(about))
    return null;
  if (cue.MANNER.test(does) || cue.SCHEDULE.test(said) || !isAllSteps(does, sentence)) return null;
  // A job that is there already: whether this changes it or is another one is not for code to say.
  if ((around.tasks ?? []).some((t) => speaksOf(said, t) || isLike(about, t))) return null;
  return { home: 'task', sure: true };
}
const speaksOf = (said: string, t: KnownTask): boolean =>
  [t.title.toLowerCase(), t.name.replaceAll('-', ' '), ...(t.places ?? []).map((p) => p.toLowerCase())].some(
    (x) => x.length > 2 && new RegExp(`(?<![\\p{L}\\p{N}])${escaped(x)}(?![\\p{L}\\p{N}])`, 'u').test(said),
  );
const isLike = (about: string, t: KnownTask): boolean => {
  const title = meant(t.title);
  return [...meant(about)].some((w) => title.has(w));
};

// -- A thing that is there, by its name

/** "The trip search task", "the task trip search", "my task called trip search". */
const named = (t: KnownTask): string => {
  const names = [...new Set([t.title.toLowerCase(), t.name.replaceAll('-', ' '), t.name])]
    .map(escaped)
    .join('|');
  return `(?:(?:the |my )?["'“”]?(?:${names})["'“”]? task|(?:the |my )?task (?:called |named )?["'“”]?(?:${names})["'“”]?)`;
};
const FOR_GOOD = '(?: (?:for good|completely|entirely|altogether|forever))?';
/** A new name: a few words, and none that says when, where or what else. */
const NAME = `["'“”]?([\\p{L}\\p{N}][\\p{L}\\p{N}&'-]{0,20}(?: [\\p{L}\\p{N}&'-]{1,20}){0,2})["'“”]?`;
const NO_NAME =
  /(?<![\p{L}])(?:to|and|or|then|when|if|about|because|so|at|on|by|please|before|after|until|while|as|in|for|is|time|once|just|back|off|it|its|this|that|me|you|for|something|anything|whatever|name|title)(?![\p{L}])/u;
/** He wrote it as a name, with a capital or in quotes. "Something shorter" and "do" are none, and the model asks or reads. */
export const isWrittenAsName = (to: string, sentence: string): boolean => {
  const at = sentence.toLowerCase().lastIndexOf(to);
  return at > 0 && (/^[\p{Lu}\p{N}]/u.test(sentence.slice(at)) || /["'“”‘„]/u.test(sentence.charAt(at - 1)));
};
/** Words that make it more than one order, or an order about a thing that only he knows. */
const LEFT_OVER =
  /[,;:?]|(?<![\p{L}])(?:it|this|that|these|those|here|there|and|because|so that|i|i'm|we|please)(?![\p{L}])/u;

const IN_A_TASK = whole(`[\\p{L}-]+ ${OBJECT}`);

function ofThing(sentence: string, said: string, around: Around): Reading | null {
  const tasks = around.tasks ?? [];
  // The name of another task is a name however he writes it, and he is told that it is taken.
  const isTaken = (to: string): boolean => tasks.some((t) => [t.title.toLowerCase(), t.name].includes(to));
  const hits = tasks.flatMap((t): Reading[] => {
    const it = named(t);
    if (whole(`(?:forget|delete|remove|unlearn) ${it}${FOR_GOOD}`).test(said))
      return [{ home: 'task', sure: true, task: t.name, act: 'remove' }];
    const to =
      new RegExp(`^rename ${it} (?:to|as|into) ${NAME}$`, 'u').exec(said)?.[1] ??
      new RegExp(`^call ${it} ${NAME}(?: from now on| in future)?$`, 'u').exec(said)?.[1];
    if (to !== undefined && !NO_NAME.test(to) && (isWrittenAsName(to, sentence) || isTaken(to)))
      return [{ home: 'task', sure: true, task: t.name, act: 'rename', to: to.trim() }];
    const rule = new RegExp(
      `^(?:(?:from now on|in future),? )?(?:in|for) ${it},? (?:always|never) (.{3,120})$`,
      'u',
    ).exec(said)?.[1];
    return rule !== undefined && cue.STARTS_DO.test(rule) && IN_A_TASK.test(rule)
      ? [{ home: 'task_rule', sure: true, task: t.name }]
      : [];
  });
  const [only] = hits;
  return hits.length === 1 && only !== undefined ? only : null;
}

const DROPS_RULE =
  /^(?:forget|delete|remove|drop|unlearn) (?:the|my|that) rule (?:about|on|that|with|for|of|against) (.{3,100})$/u;
/** "Forget the rule about red-eyes": every word of it stands in one rule and in no other. */
function ofRule(said: string, around: Around): Reading | null {
  const about = DROPS_RULE.exec(said)?.[1];
  if (about === undefined || LEFT_OVER.test(about)) return null;
  const words = [...meant(about)];
  const hits = (around.rules ?? []).filter((r) => {
    const has = meant(r.words);
    return words.length > 0 && words.every((w) => has.has(w));
  });
  const [only] = hits;
  if (hits.length !== 1 || only === undefined) return null;
  return {
    ...{ home: only.home, sure: true, act: 'remove' as const },
    ...(only.task === undefined ? {} : { task: only.task }),
  };
}

const TAKES_BACK =
  /^(?:no )?(?:undo(?: (?:that|this|it))?|take (?:that|this|it) back|revert (?:that|this|it))$/u;
/** Right after the answer that did it, and at no other time, "undo that" has one meaning. */
function ofLast(said: string, around: Around): Reading | null {
  if (around.fresh !== true || around.last == null || !TAKES_BACK.test(said.replace(/,/g, ''))) return null;
  const home: Home = around.last === 'task_rule' ? 'task' : around.last;
  const act: Act = 'undo';
  const ofTasks = home === 'task' && around.recent != null;
  return { home, sure: true, act, ...(ofTasks ? { task: around.recent as string } : {}) };
}

// -- What others keep. Code of this part writes none of it.

const REMEMBERS =
  /^(?:remember|note|keep in mind) that (?:i|i'm|i've|my|we|we're|our)(?![\p{L}]) ?(.{3,160})$/u;
const REMINDS = /^remind me to [\p{L}].{2,160}$/u;
const EVERY = new RegExp(
  `^(?:every|each) (?:day|morning|evening|night|weekday|week|month|(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?: (?:morning|evening|night|afternoon))?(?: at [\\d:]{1,5}(?: ?[ap]m)?)?,? (?:send|give|check|look|search|read|open|sum|list) .{3,160}$`,
  'u',
);
const FOR_THE_VAULT =
  /^(?:my|our|the) (?:[\p{L}\p{N}.&'-]+ ){0,5}?(?:code|number|password|pin|id|key|rate|membership)(?: (?:at|for|of) (?:the |my )?[\p{L}\p{N}.&' -]{2,40})? is \S+$/u;

function ofOthers(said: string, sentence: string): Reading | null {
  const lasts =
    cue.ASKING.test(said) ||
    cue.ALL_BOTS.test(said) ||
    /(?<![\p{L}])(?:always|never|you|your|rule|task)(?![\p{L}])/u.test(said);
  if (lasts) return null;
  if (
    FOR_THE_VAULT.test(said) &&
    cue.CREDENTIAL.test(said) &&
    /\d/u.test(sentence) &&
    !cue.NO_CREDENTIAL.test(said)
  )
    return { home: 'vault', sure: true };
  if (REMEMBERS.test(said) && !/\d{4}/u.test(said) && !cue.CREDENTIAL.test(said))
    return { home: 'memory', sure: true };
  if (REMINDS.test(said) || (EVERY.test(said) && !cue.MANNER.test(said)))
    return { home: 'routine', sure: true };
  return null;
}

/** The home of a sentence that one closed form takes whole. Null: no form does, or more than one. */
export function certain(sentence: string, around: Around): Reading | null {
  const said = bare(sentence);
  const back = ofLast(said, around);
  if (back !== null) return back;
  const others = sentence.includes('?') ? null : ofOthers(said, sentence);
  if (others !== null) return others;
  // "From now on" holds the word "now", which speaks of a moment everywhere else.
  if (isDoubtful(sentence, said.replace(/from now on/gu, ' '))) return null;
  const all = [
    ofManner(said, around),
    ofTask(sentence, said, around),
    ofThing(sentence, said, around),
    ofRule(said, around),
  ].filter((r) => r !== null);
  return all.length === 1 ? (all[0] ?? null) : null;
}

/** What a joined step does: a word of work, or one of what it takes and leaves. */
const TAKES = `(?:${WORK}|use|take|include|open|show|leave out|skip)`;
/** "Over 90 euros a day": a number, and what it counts. */
const LIMIT =
  '(?: (?:over|under|above|below|for (?:more|less) than|with (?:more|less) than) [$€£]?\\d[\\d.,]*(?: \\p{L}+){0,3})?';
const JOINS = whole(
  `(?:(?:then|after that|afterwards|finally|at the end|never|always|only)[ ,]+)+(?:first |also |please )?(?:${TAKES}|(?<=never )(?:book|buy|order|pay|send|spend)) (?:for )?(?:${OBJECT}${LIMIT}|them(?: (?:by|with) ${NOUN})?)`,
);
/** "Then compare the two." after a sentence that teaches: a part of the job, and not a request beside it. */
export const goesOn = (sentence: string): boolean => {
  const said = bare(sentence);
  const parts = said.split(/[,;](?= )/u).map((x) => x.trim());
  return (
    parts.every((part, i) => JOINS.test(part) || (i > 0 && isAllSteps(part, sentence))) &&
    !isDoubtful(sentence, said) &&
    !cue.MANNER.test(said) &&
    !cue.SCHEDULE.test(said)
  );
};

/**
 * What people say beside anything, and what turns nothing: a greeting, a thank-you, a yes. Every other neighbour that is
 * no sure statement itself leaves the whole message to the model: "Not today.", "Find the mistake.", "Good idea or bad?"
 * and "Write a sign for the office." all say what the sentence beside them is.
 */
export const isSmallTalk = (sentence: string): boolean =>
  !sentence.includes('?') &&
  // "Hmm." is no word, and still a doubt.
  !/^\W*(?:hm+|well|actually|basically|honestly|listen|look)\W*$/iu.test(sentence) &&
  /^(?:|(?:(?:ok|okay|yes|great|perfect|and|hi|hello|hey|good morning)[ ,]+)?(?:(?:many )?thanks(?: a lot| so much| again| in advance)?|thank you(?: very much| so much| again| in advance)?|thx|cheers|please|ok|okay|alright|all right)|good (?:morning|afternoon|evening|day)|(?:hi|hello|hey)(?: there| again)?|perfect|great|cool|nice|yes|yep|danke|gracias|merci|hallo|hola|bonjour)$/u.test(
    bare(sentence),
  );
