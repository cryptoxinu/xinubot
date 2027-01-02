import { sentencesOf } from '../../memory/pass/own-words.ts';
import { recognise } from '../../vault/recognise.ts';
import type { Home } from '../schema/types.ts';
import { type Act, readAct, spelled } from './acts.ts';
import * as cue from './cues.ts';
import { STAND_IN, spokenPlainly } from './spoken.ts';
import { dictatedIn, holdsForGood } from './dictated.ts';
import { mayTakeBack } from './taking-back.ts';
import { bare, certain, goesOn, isDoubtful, isSmallTalk } from './sure.ts';
import { read as aboutModels } from '../../model-control/words.ts';

/** A task as far as a sentence can mean it. */
export interface KnownTask {
  name: string;
  title: string;
  /** The names of the places where it looks. */
  places?: readonly string[];
}
/** What is known beside the sentence itself. */
export interface Around {
  /** The tasks of this bot. */
  tasks?: readonly KnownTask[];
  /** The task that ran, was taught or was changed last in this thread. */
  recent?: string | null;
  /** The home of what was taught or changed last in this thread. Without it, that of `recent`. */
  last?: Home | null;
  /** Nothing was said or done since that, so "undo that" can mean nothing else. */
  fresh?: boolean;
  /** The rules that hold, of the tasks, of this bot and of all bots. */
  rules?: readonly KnownRule[];
  /** Something stands beside these words that they can speak of: what was pasted, quoted or attached with them. */
  hasMore?: boolean;
  /** The message before announced a text for somebody else, and this can be it. */
  isAnnounced?: boolean;
}
export interface KnownRule {
  home: Extract<Home, 'task_rule' | 'bot_rule' | 'all_bots_rule'>;
  task?: string;
  words: string;
}
export interface Reading {
  /** Where the sentence belongs, or null: a question, a request for once, small talk. */
  home: Home | null;
  /**
   * True only where one closed form takes the whole sentence (`sure.ts`). Otherwise `home` is a guess to begin with, and
   * the model that answers decides, in the turn it runs anyway.
   */
  sure: boolean;
  /** The task that is meant, for `task_rule` and for a `task` that is there already. */
  task?: string;
  /** Something that is there is to go, to have another name or to be as before. `home` says of what kind it is. */
  act?: Act;
  /** For `rename`. */
  to?: string;
  /** A mode or a permission. The policy engine holds it, and a line of text would not change it. */
  setting?: true;
}

const NONE: Reading = { home: null, sure: true };
const at = (home: Home, sure = true, task?: string | null): Reading => ({
  home,
  sure,
  ...(task === undefined || task === null ? {} : { task }),
});

export const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** The task whose title or name the words hold. The longest name wins. */
export function namedTask(words: string, tasks: readonly KnownTask[]): string | null {
  const said = spokenPlainly(words);
  const hits = tasks.flatMap((t) =>
    [t.title.toLowerCase(), t.name.replaceAll('-', ' '), t.name]
      .filter(
        (n) => n !== '' && new RegExp(`(?<![\\p{L}\\p{N}])${escaped(n)}(?![\\p{L}\\p{N}])`, 'u').test(said),
      )
      .map((n) => ({ name: t.name, length: n.length })),
  );
  return hits.sort((a, b) => b.length - a.length)[0]?.name ?? null;
}

const QUESTION =
  /^(?:what|which|who|whose|where|how|why|do|does|did|is|are|was|were|am|has|have|will|would|could|should|can i|can we|may i|shall|was|wer|wie|wo|warum|qué|cómo|dónde|quoi|comment|où)(?![\p{L}\p{N}])/u;
/** "Can you", "could you please": a question in form and a request in meaning. */
const POLITE =
  /^(?:(?:can|could|would|will) (?:you|u)(?: please)?(?: just)?|would you mind|i(?:'d| would) (?:be (?:glad|happy|grateful) if|appreciate it if) you(?: could| would)?|kannst du(?: bitte)?|könntest du(?: bitte)?|puedes|peux-tu|pourrais-tu) /u;
/** "..., okay?" asks for nothing. */
const TAG =
  /,? (?:ok|okay|right|alright|please|will you|would you|got it|understood|deal|thanks|thank you)\?*$/u;
const SEVERAL = /[,;:]|\b(?:and|then|also|plus|first|und|dann|y|et|puis)\b/u;
/** Where the moment ends and what is to be done begins: the first comma, or the first word of doing after the opener. */
const doesSomething = (said: string, opener: RegExpExecArray | null): boolean => {
  const rest = opener === null ? said : said.slice(opener.index + opener[0].length);
  return (
    cue.DO.test(rest) ||
    cue.DO_SOMETHING.test(rest) ||
    cue.TOLD.test(rest) ||
    cue.WANTS_SHOWN.test(rest) ||
    /[,:].*\p{L}/u.test(rest)
  );
};

/**
 * The one call that reads a sentence of the owner (R-374). It gives the home that the words speak for, always one, and
 * says whether it is sure of it. It calls no model and reads nothing but what it is given.
 */
export function readSentence(sentence: string, around: Around = {}): Reading {
  const to = addressedTo(sentence, around.tasks ?? []);
  if (to !== null) return changeOf(sentence.slice(to.start), around, to.task);
  const guess = guessed(sentence, around);
  const sure = certain(sentence, around);
  // Two readers that know nothing of each other have to come to the same.
  if (sure !== null && sure.home === guess.home && sure.act === guess.act) return sure;
  return guess.home === null && isNothing(sentence) ? NONE : { ...guess, sure: false };
}
/** Where the words speak for, by the weight of what they hold. It is right most of the time, and never acted on alone. */
function guessed(sentence: string, around: Around): Reading {
  if (isAboutModels(sentence)) return { home: null, sure: false };
  const reading = readingOf(sentence, around);
  const isRule = reading.home === 'bot_rule' || reading.home === 'all_bots_rule';
  return isRule && reading.act === undefined && cue.SETTING.test(spokenPlainly(sentence).replace(TAG, ''))
    ? { ...reading, setting: true }
    : reading;
}
/** "Switch the model to X from now on" is no rule in a file: the control of the models reads it (R-509). */
const isAboutModels = (sentence: string): boolean => {
  const said = aboutModels(sentence);
  return said?.kind === 'change' ? said.by === 'word' : said?.kind === 'undo' && said.named;
};
/** A plain question, and the few words that people say beside the matter: nothing in them can be meant for good. */
const isNothing = (sentence: string): boolean => {
  const said = bare(sentence);
  if (
    /^(?:|never ?mind|go on|well done|good (?:morning|night|evening|job|work|idea)|sounds good|thanks a lot|perfect|great|cool|nice|yes|no|yep|nope)$/u.test(
      said,
    )
  )
    return true;
  const hasCue = [
    cue.STANDING,
    cue.ASKING,
    cue.METHOD,
    cue.NEXT_TIME,
    cue.ALL_BOTS,
    cue.SCHEDULE,
    cue.REMIND,
  ];
  return (
    QUESTION.test(said) && ![...hasCue, cue.TELL_WHEN, cue.MANNER, cue.CHANGES].some((c) => c.test(said))
  );
};
function readingOf(sentence: string, around: Around): Reading {
  const plain = spokenPlainly(sentence).replace(TAG, '');
  const said = plain.replace(POLITE, '').replace(/\?+$/u, '');
  if (said === '' || cue.TALK.test(said)) return NONE;
  const tasks = around.tasks ?? [];
  const named = namedTask(sentence, tasks);
  const job = named ?? around.recent ?? null;
  const recent = around.recent ?? null;
  const last = around.last === undefined ? (recent === null ? null : ('task' as const)) : around.last;
  const title = tasks.find((t) => t.name === named)?.title.toLowerCase();
  const names = title === undefined || named === null ? {} : { names: [title, ...spelled(named)] };
  const act = readAct(said, { named, recent, last, ...names });
  if (act !== null) return act;
  const all = cue.ALL_BOTS.test(said);
  const asks = QUESTION.test(said) || (said.length === plain.length - 1 && plain.endsWith('?'));
  const timed = timedReading(said);
  const teaching = teachingReading(
    said,
    { job, named },
    all,
    timed !== null,
    cue.DO_AT_A_NAME.test(sentence),
  );
  if (teaching !== null) return teaching;

  const secret = secretReading(sentence, said);
  if (secret !== null && !(timed?.sure === true && !cue.CREDENTIAL.test(said))) return secret;
  if (timed !== null && !asks && !(all && cue.STANDING.test(said))) return timed;
  if (asks || (cue.WHEN_DONE.test(said) && !ALWAYS.test(said))) return NONE;

  if (cue.REMEMBER.test(said) && !tells(withoutRemember(said))) return at('memory');
  const standing = cue.STANDING.test(said);
  const told = tells(said);
  if (all) {
    if (cue.SHOULD_KNOW.test(said) && !told) return at('memory', false);
    if (standing || told || cue.MANNER.test(said) || cue.HAS_TO.test(said) || cue.NEGATED.test(said))
      return at('all_bots_rule', standing || told);
  }
  if (named !== null && !(standing && forOnce(said))) {
    // "In the trip search use Kestrel" changes it. "Find me a restaurant" asks for it, whatever it is called.
    const inIt = isSaidOf(said, tasks.find((t) => t.name === named) ?? { name: named, title: named });
    const changes = cue.CHANGES.test(said) || cue.HAS_TO.test(said);
    if (standing || (inIt && (told || changes)) || (changes && !cue.ASKS_FOR.test(said)))
      return at('task_rule', true, named);
    if (told && cue.ASKS_FOR.test(said)) return NONE;
  }
  if (named === null && !all && (standing || cue.LESS_OR_MORE.test(said)) && !forOnce(said)) {
    const [only, ...more] = tasksAt(said, tasks);
    const now = [only, ...more].find((t) => t?.name === recent);
    // Where several tasks look at that place, the bot asks which of them is meant.
    if (only !== undefined) return at('task_rule', true, more.length === 0 ? only.name : (now?.name ?? null));
  }
  if (cue.THIS_JOB.test(said) && (standing || told) && !forOnce(said))
    return at('task_rule', job !== null, job);
  if (isOwnLife(said) && !(around.recent != null && /any ?more|in there|in it$/u.test(said)))
    return at('memory');
  if (standing && !forOnce(said)) return standingReading(said, around.recent ?? null, told);
  if (around.recent !== undefined && around.recent !== null) {
    const change = changeReading(said, around.recent, told);
    if (change !== null) return change;
  }
  if (cue.WANTS_HAVE.test(said) && forOnce(said)) return NONE;
  if (cue.TASTE.test(said) && !told) return at('memory', !cue.WANTS_SHOWN.test(said));
  if (told) {
    // "Keep your answers short" holds for good without a word that says so. "Keep the summary short" may be for once.
    // A singular object describes this response. An explicit standing order was read above.
    const oneAnswer = /\b(?:the|this|that) (?:answer|reply|response)\b/u.test(said);
    const manner = cue.MANNER.test(said) && !oneAnswer && !forOnce(said) && aboutTheBot(said);
    return manner ? at('bot_rule', false) : NONE;
  }
  if (/^(?:i|we|my|our|ich|wir|mein\p{L}*)(?![\p{L}\p{N}])/u.test(said) && said.split(' ').length > 1)
    return at('memory', false);
  const about = /^(?:this|that|it|these|those|there|they|it's|that's)(?![\p{L}])/u.test(said);
  if (!about && cue.IS_SO.test(said) && said.split(' ').length > 2) return at('memory', false);
  return NONE;
}

/** The first words of a message that says which task it is about. */
export const ADDRESS = /^\s*change [^:]{1,100}:\s*$/iu;
/** "Change Trip search: skip basic economy": the note of a task writes so, and all that follows is about that task. */
export function addressedTo(
  words: string,
  tasks: readonly KnownTask[],
): { task: string; start: number } | null {
  for (const t of tasks) {
    const opens = new RegExp(`^\\s*change (?:the |my |your )?${escaped(t.title)}\\s*:\\s*(?=\\S)`, 'iu').exec(
      words,
    );
    if (opens !== null) return { task: t.name, start: opens[0].length };
  }
  return null;
}
/** What is said to a task by its name is meant for it, unless it is talk, a question, a secret or a time. */
function changeOf(sentence: string, around: Around, task: string): Reading {
  const r = guessed(sentence, { ...around, recent: task, last: 'task' });
  if (r.act !== undefined) return { ...r, sure: r.act === 'rename' && CALL_IT.test(bare(sentence)) };
  if (r.home === 'vault' || r.home === 'routine') return { ...r, sure: false };
  // "Thanks!" alone is a tag without a sentence before it.
  const said = ` ${spokenPlainly(sentence)}`.replace(TAG, '').trim();
  if (said === '' || /\?\s*$/u.test(sentence) || cue.TALK.test(said)) return NONE;
  return {
    home: r.home === 'task' ? 'task' : 'task_rule',
    sure: !isDoubtful(sentence, bare(sentence)),
    task,
  };
}
const CALL_IT =
  /^(?:call|rename) it (?:to )?(?!(?:back|off|a|an|when|if|to|and|now|then)(?![\p{L}]))[\p{L}\p{N}&'-]+(?: (?!(?:and|then|when|if|to|instead)(?![\p{L}]))[\p{L}\p{N}&'-]+){0,3}$/u;

/** "In the trip search", "for my trip search". */
const isSaidOf = (said: string, t: KnownTask): boolean =>
  [t.title.toLowerCase(), t.name.replaceAll('-', ' ')].some((x) =>
    new RegExp(
      `(?<![\\p{L}])(?:in|for|with|to|from|on|during) (?:the |my |your |this |that )?${escaped(x)}(?![\\p{L}])`,
      'u',
    ).test(said),
  );
/** The tasks that look at a place which the words name. */
export const tasksAt = (said: string, tasks: readonly KnownTask[]): KnownTask[] =>
  tasks.filter((t) =>
    (t.places ?? []).some(
      (p) =>
        p.length > 2 &&
        new RegExp(`(?<![\\p{L}\\p{N}])${escaped(p.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u').test(
          said.toLowerCase(),
        ),
    ),
  );
const ALWAYS = cue.any('always|never|from now on|every time|each time|whenever|immer|nie|siempre|toujours');
/** "From now on" and "every morning" speak of no moment, though "now" and "morning" do. */
export const forOnce = (said: string): boolean =>
  cue.NOW.test([cue.STANDING, cue.SCHEDULE].reduce((t, p) => t.replace(new RegExp(p, 'gu'), ' '), said));
/** Without the words of time that open it: "from now on leave out", "every morning give me". */
const core = (said: string): string =>
  said
    .replace(new RegExp(`^(?:${cue.STANDING.source}|${cue.SCHEDULE.source})[ ,:]*`, 'u'), '')
    .replace(/^(?:um|at|by|bei) [^ ]+ /u, '');
const withoutRemember = (said: string): string => said.replace(new RegExp(cue.REMEMBER, 'gu'), ' ').trim();
/** Whether the bot is told to do or to leave something. */
const tells = (said: string): boolean =>
  cue.STARTS_DO.test(said) ||
  cue.STARTS_DO.test(core(said)) ||
  cue.TOLD.test(said) ||
  cue.WANTS_SHOWN.test(said) ||
  (cue.NEGATED.test(said) && cue.DO.test(said) && !cue.OF_THE_WORLD.test(said));
const aboutTheBot = (said: string): boolean =>
  /(?<![\p{L}])(?:you|your|me)(?![\p{L}])/u.test(said) || cue.STARTS_DO.test(said);
const isOwnLife = (said: string): boolean =>
  cue.OWN_LIFE.test(said) &&
  !cue.WANTS_SHOWN.test(said) &&
  !/(?<![\p{L}])(?:you|your)(?![\p{L}])/u.test(said);

function teachingReading(
  said: string,
  { job, named }: { job: string | null; named: string | null },
  all: boolean,
  timed: boolean,
  atName: boolean,
): Reading | null {
  const asking = cue.ASKING.exec(said);
  const method = cue.METHOD.exec(said);
  if (asking !== null && (atName || doesSomething(said, asking))) {
    // "Whenever I ask you something, answer briefly" is how a bot behaves and no job; "never" said of it is a rule.
    if (isManner(said, asking)) return at(all ? 'all_bots_rule' : 'bot_rule', false);
    return at('task', true);
  }
  const next = cue.NEXT_TIME.exec(said);
  if (next !== null && method === null) return job === null ? at('task', false) : at('task_rule', true, job);
  if (method !== null && !cue.NEGATED.test(said.slice(0, method.index)))
    // "This is how I want my invoices done" is a job of its own, whatever ran before it.
    return at('task', true, POINTS.test(said) ? job : named);
  if (cue.ASKED_SOMEHOW.test(said) && cue.DO.test(said)) return at('task', false);
  if (cue.MEANS.test(said)) return at('task', true);
  const wanting = cue.WANTING.exec(said);
  if (wanting !== null && !timed && doesSomething(said, wanting)) {
    const rest = said.slice(wanting.index + wanting[0].length);
    if (cue.TASTE.test(rest) && !cue.DO.test(rest)) return at('memory', false);
    return cue.DO.test(rest) || cue.TOLD.test(said) || cue.WANTS_SHOWN.test(rest) ? at('task', true) : null;
  }
  return null;
}
/** "It", "that", "this one", "what you just did": the job that was talked of. */
const POINTS =
  /(?<![\p{L}])(?:want|do|like|save|keep|remember|handle|have|need) (?:it|that|this|this one|that one|what you (?:just )?did)(?![\p{L}])(?! (?:\p{L}+ ){0,2}(?:for|with|of) (?:my|the|a) )/u;
const ANYTHING =
  /^ ?(?:to )?(?:you |u )?(?:for )?(?:something|anything|a question|any question|questions|whatever|a thing|things|stuff)?(?: to do)?(?: \p{L}+){0,2}$/u;
function isManner(said: string, asking: RegExpExecArray): boolean {
  const rest = said.slice(asking.index + asking[0].length);
  const cut = rest.search(/[,:]/u);
  return (
    cut >= 0 &&
    ANYTHING.test(rest.slice(0, cut)) &&
    cue.MANNER.test(rest.slice(cut)) &&
    !SEVERAL.test(rest.slice(cut + 1))
  );
}

function timedReading(said: string): Reading | null {
  const denied =
    /(?<![\p{L}])no (?:\p{L}+ ){1,3}(?:on|at|in|before|after) /u.test(said) ||
    /^(?:[^,]*, )?(?:\p{L}+ )?(?:never|do not|don't|dont|stop|nie|nunca)(?![\p{L}])/u.test(said);
  if (denied) return null;
  if (cue.REMIND.test(said)) return at('routine');
  const told = tells(said) || cue.DO.test(said) || cue.WANTS_HAVE.test(said);
  if (cue.TELL_WHEN.test(said)) {
    // "Always tell me when you are unsure" is how a bot behaves.
    if (
      /(?:when(?:ever)?|if|once|before|as soon as|every time|each time) (?:you|you're)(?![\p{L}])/u.test(said)
    )
      return null;
    return at('routine');
  }
  if (cue.SCHEDULE.test(said)) {
    if (
      /^(?:i|we|he|she|they|my|our|his|her|their|there|the)(?![\p{L}])/u.test(said) &&
      !cue.WANTS_SHOWN.test(said) &&
      !cue.WANTS_HAVE.test(said) &&
      !cue.TOLD.test(said) &&
      !cue.DO.test(said.replace(/^[^,]*,/u, ''))
    )
      return null;
    // "Every first Monday, water plan and shopping list": no word of doing, and still something to be done.
    const opens = new RegExp(
      `^(?:${cue.SCHEDULE.source})[^,]{0,30}, (?!(?:i|we|he|she|they|my|our|there|it)(?![\\p{L}]))`,
      'u',
    );
    return told ? at('routine') : opens.test(said) ? at('routine', false) : null;
  }
  if (cue.WATCH.test(said) && !forOnce(said) && cue.STARTS_DO.test(said)) return at('routine', false);
  const event = cue.EVENT.exec(said);
  if (event !== null && told && !cue.OWN_LIFE.test(said)) return at('routine', false);
  return null;
}

const EVERYONE = cue.any('everyone|everybody|nobody|no one');
function standingReading(said: string, recent: string | null, told: boolean): Reading {
  const manner = cue.MANNER.test(said);
  if (EVERYONE.test(said) && manner) return at('all_bots_rule', false);
  if (recent !== null && /any ?more|no longer|in there/u.test(said) && !cue.MANNER.test(said))
    return at('task_rule', true, recent);
  if (cue.WANTS_HAVE.test(said) && manner) return at('bot_rule', true);
  if (!told && cue.TASTE.test(said) && /^(?:i|we|my|our)(?![\p{L}])/u.test(said)) return at('memory', false);
  if (recent !== null && !manner) return at('task_rule', true, recent);
  if (!told && !manner && cue.OF_THE_WORLD.test(said) && !/^(?:the|it|that|this) /u.test(said))
    return at('memory', false);
  return at('bot_rule', manner || recent === null);
}

function changeReading(said: string, recent: string, told: boolean): Reading | null {
  if (forOnce(said)) return null;
  const starts =
    cue.STARTS_CHANGE.test(
      said.replace(/^(?:you (?:can|could|may|should|might)(?: also| just)?|let's|let us) /u, ''),
    ) || /^(?:i|we) (?:don't|do not|no longer) (?:want|need) /u.test(said);
  if (cue.CHANGES.test(said) && (starts || told)) return at('task_rule', starts, recent);
  const words = said.split(' ').length;
  if (starts && words <= 12) return at('task_rule', false, recent);
  if (cue.CHANGES.test(said) && words <= 6 && !cue.IS_SO.test(said)) return at('task_rule', false, recent);
  return null;
}

/** Four digits or more, or letters and digits together. */
const VALUE =
  /(?<![\p{L}\p{N}])(?:(?=[\p{L}\p{N}-]*\d)(?=[\p{L}\p{N}-]*\p{Lu})[\p{L}\p{N}-]{5,}|\d(?:[ -]?\d){3,})(?![\p{L}\p{N}])/u;
const LONG =
  /(?<![\p{L}\p{N}])(?:(?=[\p{L}\p{N}-]*\d{2})(?=[\p{L}\p{N}-]*\p{Lu}{2})[\p{L}\p{N}-]{6,}|\d{6,})(?![\p{L}\p{N}])|\b(?:opens?|unlocks?) with \d{4,}/u;
const asksFor = (said: string): boolean =>
  cue.STARTS_DO.test(said) && !/^(?:use|remember|keep|save|store|note|add) /u.test(said);
function secretReading(sentence: string, said: string): Reading | null {
  const named = cue.CREDENTIAL.test(said);
  const found = recognise(sentence).filter(
    (f) =>
      f.field !== 'network' &&
      f.field !== 'expiry' &&
      f.kind !== 'note' &&
      (named || !['pair', 'word'].includes(f.by)),
  );
  // A number or a code that stands beside the name of what it is: "my Marriott number is ...".
  const value = named && !asksFor(said) && VALUE.test(sentence) && !cue.NO_CREDENTIAL.test(said);
  // Few words and a long number or a mixed one: "Hertz CDP 1884402". What it is the model will say.
  const bare =
    !asksFor(said) &&
    said.split(' ').length <= 9 &&
    LONG.test(sentence) &&
    !cue.HAS_A_NUMBER.test(said) &&
    !cue.NO_CREDENTIAL.test(said);
  if (found.length === 0 && !value && bare) return at('vault', false);
  if (found.length === 0 && !value) return null;
  if (cue.NO_CREDENTIAL.test(said) && !cue.CREDENTIAL.test(said)) return null;
  return at('vault', cue.CREDENTIAL.test(said) || found.some((f) => f.by !== 'pair'));
}

export interface ReadStatement extends Reading {
  start: number;
  end: number;
  home: Home;
  /** It may be a part of a text for somebody else. */
  mayBeText?: true;
}
/** A sentence that the model that answers has to read, since code does not know whether it is meant for good. */
export interface Doubt {
  /** Its number in the message, from 1. */
  n: number;
  start: number;
  end: number;
  /** What code would take it for, if anything. */
  guess?: ReadStatement;
  /** It may be a part of a text for somebody else, and the model is told so. */
  mayBeText?: true;
}
/** The first words of a sentence that go on with the task before it. */
const GOES_ON =
  /^(?:and|also|then|after that|afterwards|next|finally|first|second|third|lastly|plus|at the end|once (?:that|you)|when (?:that|you)|if|for (?:that|this|it)|use|with|from|it|them|there|the (?:result|answer|list|table)|und|dann|auch|danach|zum schluss|luego|después|ensuite|puis)(?![\p{L}])/u;

/**
 * Every statement in the owner's words of one message, each with its place and its one home. What follows a task and
 * tells how to do it belongs to that task: it is one statement.
 */
export const readWords = (words: string, around: Around = {}): ReadStatement[] =>
  readMessage(words, around).statements;
/**
 * The statements, and what of the message somebody else has to read. A sentence is read with its neighbours: code is sure
 * of all of them or of none, since any of them can say what the others are (R-529, point 1).
 */
export function readMessage(
  words: string,
  around: Around = {},
): { statements: ReadStatement[]; doubts: Doubt[] } {
  const statements: ReadStatement[] = [];
  const doubts: Doubt[] = [];
  const to = addressedTo(words, around.tasks ?? []);
  let recent = around.recent ?? null;
  let isClouded = around.hasMore === true || around.isAnnounced === true;
  const dictated = to === null ? dictatedIn(words) : [];
  const sentences = sentencesIn(words);
  const isAlone = sentences.filter((s) => !isSmallTalk(words.slice(s.start, s.end))).length < 2;
  for (const [i, s] of sentences.entries()) {
    const isOpening = to !== null && s.start < to.start && s.end <= to.start;
    if (isOpening) continue;
    const start = to === null ? s.start : Math.max(s.start, to.start);
    const text = words.slice(start, s.end);
    const inText = dictated.filter((d) => d.start < s.end && s.start < d.end);
    if (inText.length > 0) isClouded = true;
    if (inText.some((d) => d.isSure)) {
      // It teaches nothing, and still nobody passes over a word that holds for good without having read it.
      if (holdsForGood(text)) doubts.push({ n: i + 1, start, end: s.end, mayBeText: true });
      continue;
    }
    const mayBeText = inText.length > 0 || around.isAnnounced === true ? { mayBeText: true as const } : {};
    const at = { start, end: s.end, ...mayBeText };
    const reading = to === null ? readSentence(text, { ...around, recent }) : changeOf(text, around, to.task);
    const last = statements.at(-1);
    const joins = to === null && last?.home === 'task' && words.slice(last.end, start).trim() === '';
    if (
      joins &&
      reading.home !== 'vault' &&
      reading.act === undefined &&
      belongsToTask(spokenPlainly(text), reading)
    ) {
      last.end = s.end;
      // "Find me a flight." after it can be a step and can be what is wanted now: the model that answers knows.
      isClouded ||= !goesOn(text);
      continue;
    }
    const isElsewhere = reading.home !== null && ['memory', 'vault', 'routine'].includes(reading.home);
    isClouded ||= !isAlone && !(reading.home === null ? isSmallTalk(text) : standsAlone(text, reading));
    if (reading.home === null) {
      if (!reading.sure && maySayMore(text, around)) doubts.push({ n: i + 1, ...at });
      continue;
    }
    const statement = { ...reading, home: reading.home, ...at };
    statements.push(statement);
    if (!isElsewhere || (!reading.sure && maySayMore(text, around)))
      doubts.push({ n: i + 1, ...at, ...(isElsewhere ? {} : { guess: statement }) });
    if (reading.task !== undefined) recent = reading.task;
  }
  if (isClouded) for (const x of statements) x.sure = false;
  return {
    statements,
    doubts: doubts
      .filter((d) => d.guess?.sure !== true)
      // The sentences that joined it are in it.
      .map((d) => (d.guess === undefined ? d : { ...d, end: d.guess.end })),
  };
}
/**
 * Whether a statement says nothing of its neighbours: code is sure of it, and it is ours or the vault's. "Undo that" beside
 * another sentence can mean that one, and a reminder can go on in the next sentence.
 */
const standsAlone = (text: string, r: Reading): boolean =>
  r.sure &&
  r.act !== 'undo' &&
  r.home !== 'memory' &&
  r.home !== 'routine' &&
  !isDoubtful(text, bare(text).replace(/from now on/gu, ' '));
/** The sentences of a message by their places. A stand-in of the vault is one word, whatever its name holds. */
export const sentencesIn = (words: string): { start: number; end: number }[] =>
  sentencesOf(words.replace(STAND_IN, (x) => 'v'.repeat(x.length))).map(({ start, end }) => ({ start, end }));

/** Words that can mean "for good" or speak of what was taught. It may take many for one, and should miss none. */
const LASTING =
  /(?<![\p{L}])(?:when|whenever|if i|every ?time|each time|any ?time|always|never|ever|forever|from now|future|forward|default|as a rule|next time|the way|how i|how you|this is how|here is how|here's how|teach|learn|rules?|tasks?|usual\p{L}*|habit|by .{2,40} i mean|i mean|i say|means?|call it|rename|called|forget|unlearn|undo|revert|back|any ?more|no longer|stop|no more|again|all of you|everyone|every bot|all bots|you all|both of you|should|must|have to|has to|need to|make sure|remember to|keep|save|immer|nie|wenn ich|künftig|siempre|nunca|cuando|toujours|jamais|quand)(?![\p{L}])/u;
const CHANGING =
  /(?<![\p{L}])(?:add|also|too|as well|skip|leave out|drop|without|instead|only|not|don't|dont|include|exclude|swap|remove|replace|first|before|after|at most|at least|no)(?![\p{L}])/u;
/** So few words, and no question: after a change they can be of it in ways that no list has. */
const FEW_WORDS = 8;
const isShort = (sentence: string, said: string): boolean =>
  !sentence.includes('?') && !isSmallTalk(sentence) && said.split(' ').length <= FEW_WORDS;
function maySayMore(sentence: string, around: Around): boolean {
  const said = bare(sentence);
  if (said === '') return false;
  if (LASTING.test(said) || holdsForGood(sentence)) return true;
  // "I misspoke, no German.": it can only be of what was answered just now.
  if (around.fresh === true && (mayTakeBack(said) || isShort(sentence, said))) return true;
  const tasks = around.tasks ?? [];
  const isOfTask =
    around.recent != null || namedTask(said, tasks) !== null || tasksAt(said, tasks).length > 0;
  return isOfTask && CHANGING.test(said);
}
/** "Whenever I ask for a meal, ..." after another one: it has a moment of its own, so it is a job of its own. */
const OPENS_A_JOB =
  /^(?:and |also |then )*(?:when(?:ever)?|every ?time|each time|any ?time|if|sobald|immer wenn|wenn|cada vez que|cuando|chaque fois que|quand) (?:i|we|ich|wir|yo|je) (?:ask|say|want|need|tell|request|frage|sage|will|pido|digo|demande|dis)(?![\p{L}])/u;
const belongsToTask = (said: string, r: Reading): boolean => {
  if (forOnce(said) || /\?$/u.test(said)) return false;
  if (r.home === 'task' && OPENS_A_JOB.test(said)) return false;
  if (r.home === 'all_bots_rule' || r.home === 'routine') return false;
  if (r.home === 'bot_rule') return !cue.MANNER.test(said) || cue.THIS_JOB.test(said);
  if (r.home === 'memory') return GOES_ON.test(said) && tells(said);
  return (
    tells(said) || GOES_ON.test(said) || cue.CHANGES.test(said) || (!/\?$/u.test(said) && cue.DO.test(said))
  );
};
