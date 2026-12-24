import type { Role } from './types.ts';

/** What the owner said about models. Null: something else, or nothing that is sure enough to be answered without one. */
export type Said =
  | {
      kind: 'change';
      scope: 'thread' | 'bot' | 'space' | 'everyone';
      role: Role;
      /** `other`: not the one of now. `any`: they want to choose. Else the words of a name. */
      target: 'other' | 'any' | { name: string };
      /** Nothing but the name says that a model is meant. */
      onlyName: boolean;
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
const YES =
  /^(?:yes|yep|yeah|ok|okay|sure|do it|go ahead|yes,? (?:please|do it|do that|go ahead)|please do|confirm|apply(?: it)?)$/;
const NO =
  /^(?:no|nope|no,? (?:thanks|thank you|leave it)|cancel|never ?mind|leave it(?: as it is)?|don'?t)$/;
const UNDO =
  /^(?:undo(?: (?:it|that|this))?|(?:take|change|put|turn|switch) (?:it|that|this) back|go back|revert(?: (?:it|that))?)$/;
const UNDO_NAMED =
  /^(?:undo (?:the |that )?(?:last )?model change|(?:take|change|put|switch) the models? (?:change )?back|(?:go|switch) back to the (?:old|last|previous|earlier) models?)(?: for everyone)?$/;
const WHICH =
  /^(?:which|what) (?:ai |language )?model (?:are you(?: using| on| running(?: on)?)?|do you use|is this|answers(?: here| me)?|am i talking (?:to|with)|is (?:in use|used)(?: here)?)(?: (?:now|here|right now|at the moment))?$/;

/** Only whole sentences of a few known forms. Whatever else is said goes to the model like any message. */
export function read(message: string): Said | null {
  if (message.length > 200 || message.includes('\n')) return null;
  const words = message
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[.!?\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const command = /^\/models?(?: (.+))?$/.exec(words);
  if (command !== null) return command[1] === undefined ? anyOf('') : change(`use ${command[1]}`, true);
  const said = words
    .replace(/^(?:please|hey|now|and now|then|can you|could you|would you),? /, '')
    .replace(/,? please$/, '');
  if (YES.test(said)) return { kind: 'yes' };
  if (NO.test(said)) return { kind: 'no' };
  if (UNDO_NAMED.test(said)) return { kind: 'undo', named: true };
  if (UNDO.test(said)) return { kind: 'undo', named: false };
  if (WHICH.test(said)) return { kind: 'which' };
  return change(said, false);
}

function anyOf(rest: string): Said {
  const { scope, role } = parts(rest);
  return { kind: 'change', scope, role, target: 'any', onlyName: false };
}

/** Takes who and what it is for off the end, in whatever order they stand. */
function parts(words: string): { rest: string; scope: 'thread' | 'bot' | 'space' | 'everyone'; role: Role } {
  let rest = ` ${words}`;
  let scope: 'thread' | 'bot' | 'space' | 'everyone' | null = null;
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
  return { rest: rest.trim(), scope: scope ?? 'thread', role: role ?? 'talk' };
}

function change(said: string, isCommand: boolean): Said | null {
  const { rest, scope, role } = parts(said);
  if (/^(?:change|switch) (?:the |your )?models?$/.test(rest))
    return { kind: 'change', scope, role, target: 'any', onlyName: false };
  const wanted = CHANGE.exec(rest)?.[1];
  if (wanted === undefined) return null;
  if (/^(?:the |an)?other models?$/.test(wanted) || (isCommand && /^(?:the )?other(?: one)?$/.test(wanted)))
    return { kind: 'change', scope, role, target: 'other', onlyName: false };
  if (/^(?:a |some )?(?:different|new) models?$/.test(wanted))
    return { kind: 'change', scope, role, target: 'other', onlyName: false };
  const name = wanted
    .replace(/^the /, '')
    .replace(/^models? /, '')
    .replace(/ models?$/, '');
  const isSaid =
    isCommand || name !== wanted.replace(/^the /, '') || SWITCHES.test(rest) || scope !== 'thread';
  return name === '' ? null : { kind: 'change', scope, role, target: { name }, onlyName: !isSaid };
}

/** `large 5.6` names `some-large-5-6`: each part of what was said is a part of the name. Whole: nothing of it is missing. */
export function matches(said: string, name: string): 'whole' | 'part' | null {
  const split = (s: string): string[] =>
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((p) => p !== '');
  const [asked, has] = [split(said), split(name)];
  if (asked.length === 0 || !asked.every((p) => has.includes(p))) return null;
  return asked.length === has.length ? 'whole' : 'part';
}
