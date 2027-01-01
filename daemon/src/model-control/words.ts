import type { Role } from './types.ts';

/** What the owner said about models. Null: something else, or nothing that is sure enough to be answered without one. */
export type Said =
  | {
      kind: 'change';
      scope: 'thread' | 'bot' | 'space' | 'everyone';
      role: Role;
      /**
       * `other`: not the one of now. `any`: they want to choose. `automatic`: the daemon is to choose. Else the words of
       * a name.
       */
      target: 'other' | 'any' | 'automatic' | { name: string };
      /**
       * What says that a model is meant: the command or the word itself; a sentence as it is said of models (`switch
       * to`, `for everyone`); or nothing but the name.
       */
      by: 'word' | 'form' | 'name';
      isCommand: boolean;
    }
  | { kind: 'which' }
  | { kind: 'yes' }
  | { kind: 'no' }
  /** `named`: that it is about the model is said. */
  | { kind: 'undo'; named: boolean };

const SCOPES = [
  [
    / (?:for|to|on|with) (?:everyone|everybody|all(?: of)?(?: my| the)? bots|every bot|all of them)$/,
    'everyone',
  ],
  [/ everywhere$/, 'everyone'],
  [/ (?:for|with) (?:this bot|yourself|you)(?: from now on| only)?$/, 'bot'],
  [/ (?:in|for) (?:this|the whole) space$/, 'space'],
  [/ (?:in|for) (?:this|our) (?:talk|chat|thread|conversation)$/, 'thread'],
  [/ (?:here|now|from now on|instead|please)$/, null],
  [/ for this(?: one)?$/, null],
] as const;
const ROLES = [
  [
    / (?:for|to) (?:writing|write)(?: (?:to )?(?:other people|others|people|messages|mails|emails))?$/,
    'write_out',
  ],
  [/ for (?:the )?background(?: work| tasks)?$/, 'background'],
  [/ (?:for|to look at) (?:pictures|images|photos)$/, 'vision'],
  [/ for (?:talking|chatting)$/, 'talk'],
] as const;

const CHANGE =
  /^(?:use|take|go with|try|switch(?: over)? to|change(?: over)? to|move to|change (?:the |your )?models? to) (.+)$/;
const SWITCHES = /^(?:switch|change|move)/;
/** That the choice is left to the bot. The word model has to be there, for a bot decides many things. */
const LEAVES =
  /^(?:let (?:the bot|it|yourself|the bots) (?:decide|choose|pick) (?:the|which) models?(?: to use)?|(?:you )?(?:decide|choose|pick) the models?(?: yourself)?|(?:change|switch|set) (?:the |your )?models? to auto(?:matic)?)$/;
const YES =
  /^(?:yes|yep|yeah|ok|okay|sure|do it|go ahead|yes,? (?:please|do it|do that|go ahead)|please do|confirm|apply(?: it)?)$/;
const NO =
  /^(?:no|nope|no,? (?:thanks|thank you|leave it)|cancel|never ?mind|leave it(?: as it is)?|don'?t)$/;
const UNDO =
  /^(?:undo(?: (?:it|that|this))?|(?:take|change|put|turn|switch) (?:it|that|this) back|go back|revert(?: (?:it|that))?)$/;
const UNDO_NAMED =
  /^(?:undo (?:the |that )?(?:last )?model change|(?:take|change|put|switch) the models? (?:change )?back|(?:go|switch) back to the (?:old|last|previous|earlier) models?)(?: for everyone)?$/;
const WHICH =
  /^(?:which|what) (?:ai |language )?model (?:are you(?: using| on| running(?: on)?)?|do you use|answers(?: here| me)?|am i talking (?:to|with)|is (?:in use|used)(?: here)?)(?: (?:now|here|right now|at the moment))?$/;

/** Only whole sentences of a few known forms. Whatever else is said goes to the model like any message. */
export function read(message: string): Said | null {
  if (message.length > 200 || message.includes('\n')) return null;
  const words = plain(message);
  const command = /^\/models?(?: (.+))?$/.exec(words);
  if (command !== null) return command[1] === undefined ? anyOf('') : change(`use ${command[1]}`, true);
  const said = withoutManners(words);
  if (YES.test(said)) return { kind: 'yes' };
  if (NO.test(said)) return { kind: 'no' };
  if (UNDO_NAMED.test(said)) return { kind: 'undo', named: true };
  if (UNDO.test(said)) return { kind: 'undo', named: false };
  if (WHICH.test(said)) return { kind: 'which' };
  // "Always use X" is said of the bot, unless a place is said with it.
  const always = /^always (.+)$/.exec(said)?.[1];
  return change(always ?? said, false, always === undefined || / here\b/.test(always) ? 'thread' : 'bot');
}

/** The wish of the owner as a bot passes it on. That it is about a model is certain then, as behind the command. */
export function readWish(wish: string): Extract<Said, { kind: 'change' }> | null {
  const said = withoutManners(plain(wish));
  const found = change(said, true) ?? change(`use ${said}`, true);
  return found?.kind === 'change' ? found : null;
}

const plain = (message: string): string =>
  message
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[.!?\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
const withoutManners = (words: string): string =>
  words
    .replace(/^(?:please|hey|now|and now|then|can you|could you|would you),? /, '')
    .replace(/,? please$/, '');

function anyOf(rest: string): Said {
  const { scope, role } = parts(rest);
  return { kind: 'change', scope: scope ?? 'thread', role, target: 'any', by: 'word', isCommand: true };
}

type Place = Extract<Said, { kind: 'change' }>['scope'];
/** Takes who and what it is for off the end, in whatever order they stand. `scope`: null when no place was said. */
function parts(words: string): { rest: string; scope: Place | null; role: Role } {
  let rest = ` ${words}`;
  let scope: Place | null = null;
  let role: Role | null = null;
  for (let before = ''; before !== rest;) {
    before = rest;
    for (const [form, means] of SCOPES)
      if (form.test(rest) && (scope === null || means === null)) {
        rest = rest.replace(form, '');
        scope = means ?? scope;
      }
    for (const [form, means] of ROLES)
      if (role === null && form.test(rest)) {
        rest = rest.replace(form, '');
        role = means;
      }
  }
  return { rest: rest.trim(), scope, role: role ?? 'talk' };
}

/** `preset`: the place when none was said. */
function change(said: string, isCommand: boolean, preset: Place = 'thread'): Said | null {
  const { rest, scope, role } = parts(said);
  const of = { kind: 'change', scope: scope ?? preset, role, isCommand } as const;
  if (/^(?:change|switch) (?:the |your )?models?$/.test(rest)) return { ...of, target: 'any', by: 'word' };
  if (LEAVES.test(rest)) return { ...of, target: 'automatic', by: 'word' };
  const wanted = CHANGE.exec(rest)?.[1];
  if (wanted === undefined) return null;
  if (/^(?:the )?auto(?:matic)?(?: models?| mode)?$/.test(wanted))
    return { ...of, target: 'automatic', by: isCommand || / model/.test(rest) ? 'word' : 'form' };
  if (/^(?:the |an)?other models?$/.test(wanted) || (isCommand && /^(?:the )?other(?: one)?$/.test(wanted)))
    return { ...of, target: 'other', by: 'word' };
  if (/^(?:a |some )?(?:different|new) models?$/.test(wanted)) return { ...of, target: 'other', by: 'word' };
  const name = wanted
    .replace(/^the /, '')
    .replace(/^models? /, '')
    .replace(/ models?$/, '');
  if (name === '') return null;
  const isWord = isCommand || name !== wanted.replace(/^the /, '') || / models? to /.test(rest);
  // Whoever says for whom or where it is speaks of a setting, and not of a thing to use.
  const isPlaced = scope !== null || / here\b/.test(said);
  const isForm = SWITCHES.test(rest) || isPlaced || / for this(?: one)?$/.test(said);
  return { ...of, target: { name }, by: isWord ? 'word' : isForm ? 'form' : 'name' };
}

/** The words and numbers of a name. */
export const partsOf = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((p) => p !== '');
/** Parts of names that people say of anything: a size, a speed, a grade, a count. */
const COMMON = new Set(
  (
    'large medium small big tiny mini nano micro max plus pro lite light fast flash quick turbo slow deep high low ' +
    'new old latest preview beta next last best basic free the one two three four five six seven eight nine ten ' +
    'other this that chat text code base live thinking'
  ).split(' '),
);
/**
 * Whether what was said fits this name closely enough for how it was said. A number alone, or a word that is said of
 * anything, names a model only behind the command or the word itself: "Change to 5" may be about seats.
 */
export function names(said: { name: string; by: 'word' | 'form' | 'name' }, model: string): boolean {
  const fit = matches(said.name, model);
  if (fit === null || said.by === 'word') return fit !== null;
  if (fit === 'whole') return /[a-z]/.test(said.name);
  return said.by === 'form' && partsOf(said.name).some(isOwnWord);
}
/** A word that stands for a model wherever it is said. */
export const isOwnWord = (part: string): boolean => /^[a-z]{3,}$/.test(part) && !COMMON.has(part);

/** Whether a text speaks of models: it says the word, or a word of the name of one of these. */
export function isAboutModels(text: string, models: readonly string[]): boolean {
  if (/\bmodel/i.test(text)) return true;
  const said = new Set(partsOf(text));
  return models.some((m) => partsOf(m).some((p) => isOwnWord(p) && said.has(p)));
}

const isNumber = (part: string): boolean => /^\d+$/.test(part);
/** Whether a version was said, and not a family alone. */
export const saysVersion = (said: string): boolean => partsOf(said).some(isNumber);

/** The numbers of a version. A date behind it is none of them. */
const versionOf = (name: string): string =>
  partsOf(name)
    .filter((p) => /^\d{1,3}$/.test(p))
    .join('.');
/**
 * Of those that a name fits, the ones that it means: whose name it is whole, else those of exactly the version that was
 * said, so that "5" is not 5.6. When neither says more, all of them.
 */
export function closest<T>(name: string, found: T[], modelOf: (x: T) => string): T[] {
  const whole = found.filter((x) => matches(name, modelOf(x)) === 'whole');
  if (whole.length > 0) return whole;
  const said = versionOf(name);
  const exact = said === '' ? [] : found.filter((x) => versionOf(modelOf(x)) === said);
  return exact.length > 0 ? exact : found;
}

/**
 * `large 5.6` names `some-large-5-6`: each word that was said is a part of the name, and the numbers are its version, from
 * the first on. Whole: nothing of it is missing.
 */
export function matches(said: string, name: string): 'whole' | 'part' | null {
  const [asked, has] = [partsOf(said), partsOf(name)];
  const version = has.filter(isNumber);
  const isVersion = asked.filter(isNumber).every((n, i) => n === version[i]);
  if (asked.length === 0 || !isVersion || !asked.every((p) => has.includes(p))) return null;
  return asked.length === has.length ? 'whole' : 'part';
}
