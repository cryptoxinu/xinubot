import type { MessageBlock } from '@xinu/proto';
import { atReset } from '../engine/rows.ts';
import { ownWords } from '../memory/pass/own-words.ts';
import { isLockOn } from '../unlock/settings.ts';
import { askOf } from './asks.ts';
import { changesCalendar } from './calendar-limits.ts';
import { type Case, handleOf } from './case.ts';
import { WHILE_CLOSED } from './closed-app.ts';
import { isWithin } from './ordered-sum.ts';
import { isHelperGated, serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import { isFromOwner } from './steps.ts';
import type { Installed, KeptUse, OrderAnswer, OwnOrder, ProposedAction, Which } from './types.ts';
import { Whom, holds } from './whom.ts';

// R-703, R-708: the one place that says whether the owner has ordered an act. They have opened their app with their face, and
// have said in their own words what they want. A model reads whether their words order the act, now, and which of their
// words mean whom (`owner-reader.ts`). It alone judges "not", "later", verbs and kinds of things. The code here holds what
// needs no reading:
//
// 1. every word of theirs in this work was proved in an open app, on a device of theirs, and is their own;
// 2. whoever gets something is the one they meant: by the address, as the one known person of that name or relation, or as
//    the one who wrote what is answered;
// 3. an order sends once to the same people, and nothing of this work was refused by them;
// 4. where somebody else had a word in the work, a place outside that has no person is named by them;
// 5. a sum, the name of what is installed, and the site of a kept login are held against their words or against the item.
//
// No list of words may come back here: a wrong reading is mended in the text of the reader and in its test set.

export interface Said {
  id: string;
  text: string;
  /** It is of this work, and not of the talk before it. */
  isHere: boolean;
}
/** So far back in the talk "send it" may point. */
const BACK_MS = 24 * 60 * 60_000;
const MOST = 10;

const textOf = (m: Record<string, unknown>): string =>
  ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]).trim();
const isClosedOne = (m: Record<string, unknown>): boolean => /^(?:closed|denied):/.test(String(m['proof']));

/** The words of this work, and of a day before it in its talk, oldest first. */
function wordsOf({ run, t, now }: Case): ReturnType<ReturnType<Case['t']['prepare']>['all']> {
  return t
    .prepare(
      `SELECT m.id, m.blocks, m.source, m.proof, m.run_id IN (?1, ?2) AS here,
         (m.proof GLOB 'session:*' OR m.proof GLOB 'held:*') AS proven, d.state = 'enrolled' AND d.is_owners = 1 AS theirs
       FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND (m.run_id IN (?1, ?2) OR (m.thread_id = ?3 AND m.created_at >= ?4
         AND m.n > ${atReset('?3')} AND m.n < (SELECT max(n) FROM messages WHERE run_id = ?2 AND role = 'owner')))
       ORDER BY m.n DESC LIMIT 200`,
    )
    .all([run.id, run.rootId, run.threadId, now - BACK_MS])
    .reverse();
}

/** What came there while the app was closed, or was not the owner. */
export const closedSaid = (c: Case): string[] =>
  wordsOf(c)
    .filter(isClosedOne)
    .map(textOf)
    .filter((text) => text !== '')
    .slice(-MOST);

/** The owner's proven words, oldest first. Null: some of this work are not proven, or are not theirs alone. */
export function provenSaid(c: Case): Said[] | null {
  const { run, t } = c;
  if (!isLockOn(t)) return null;
  if (!run.attended || c.isLeftBehind || run.mandate !== undefined || !isFromOwner(t, run)) return null;
  const rows = wordsOf(c);
  // What came while the app was closed orders nothing. The owner may have gone on with such a talk in their open app.
  const here = rows.filter((m) => m['here'] === 1 && !isClosedOne(m));
  const isProven = (m: (typeof rows)[number]): boolean =>
    m['proven'] === 1 && m['theirs'] === 1 && m['source'] === 'owner';
  if (here.length === 0 || !here.every(isProven)) return null;
  const said = rows.filter(isProven).flatMap((m): Said[] => {
    const text = textOf(m);
    return text === '' ? [] : [{ id: String(m['id']), text, isHere: m['here'] === 1 }];
  });
  return said.some((m) => m.isHere) ? said.slice(-MOST) : null;
}

// -- What an order answers

/** The reasons to ask that the owner's order answers. Any other is about something that they do not see in their words. */
const ANSWERS: ReadonlySet<string> = new Set([
  ...['automation', 'first_contact', 'several_people', 'group', 'invitation', 'text', 'same_text', 'new_bot'],
  ...['desktop_commit', 'bulk_trash', 'bulk_move', 'shared_calendar', 'permanent_delete'],
  ...['answers_invitation', 'whole_series', 'many_events', 'no_way_back', 'books_room', 'leaves_list'],
]);
const ANSWERS_START: ReadonlySet<string> = new Set([
  ...['mode.ask', 'mode.run_everything', 'ask_first', 'calendar.many'],
  ...['store.shared', 'store.unknown', WHILE_CLOSED],
]);
const ANSWERS_TIGHT: ReadonlySet<string> = new Set(['tight.untrusted', 'tight.disclosure', 'tight.typed']);

const DELETING: ReadonlySet<string> = new Set([
  ...['permanent_delete', 'bulk_trash', 'no_way_back', 'leaves_list'],
]);
/** A rule that has fired and asks. */
export interface Asking {
  step: number;
  ruleId: string;
}
const reasonOf = ({ ruleId }: Asking): string => {
  const ask = askOf(ruleId);
  return ask.list === 'term' ? ask.condition : ask.reason;
};
/** Whether something goes away by it, as the tool and its rules say. */
export const deletes = (asking: readonly Asking[]): boolean =>
  asking.some((x) => x.step === 4 && DELETING.has(reasonOf(x)));

/** Filled in at the very site it is saved for, unseen, and no other item could be meant. */
const isInPlace = (k: KeptUse | undefined): boolean =>
  k !== undefined && k.isFilled && k.isOnly && k.at !== '' && k.at === k.savedFor;

/** Whether an order can answer this rule at all. These three only where code has stated what it needs to hold them. */
export function isAnswered({ a }: Pick<Case, 'a'>, asking: Asking): boolean {
  const { step, ruleId } = asking;
  if (step === 4) {
    if (ruleId.startsWith('dup.')) return false;
    const reason = reasonOf(asking);
    if (reason === 'credential_release') return isInPlace(a.kept);
    if (reason === 'install') return (a.installs ?? []).length > 0;
    return reason === 'money' ? a.pays !== undefined : ANSWERS.has(reason);
  }
  if (step === 5) return ANSWERS_START.has(ruleId) || /^full_access\.(?:asks|show)\./.test(ruleId);
  if (step === 6) return ruleId === 'grant.limit';
  return step === 7 && ANSWERS_TIGHT.has(ruleId);
}

/** Xinu Host checks some acts once more by the owner's signature on them, which a session is not. */
export const mayGoByOrder = (c: Case): boolean => !isHelperGated(c.where);

/** What is read anew for each such act, as only its reader sees whether it is the very thing that the owner meant. */
export const isReadEach = (a: ProposedAction, isDeletion: boolean, isTainted: boolean): boolean =>
  a.isReadAlone === true ||
  a.kept !== undefined ||
  a.pays !== undefined ||
  a.installs !== undefined ||
  (isDeletion && isTainted);

// -- The act against the words

export const NOBODY = { answer: 'nobody could say' } as const;
export const NOT = { answer: 'not' } as const;

/** What a model has read, held against the words and the act of this moment. */
export function answerOf(c: Case): OrderAnswer {
  const { own, pays, installs = [] } = c.a;
  const said = own === undefined ? null : provenSaid(c);
  if (own === undefined || said === null) return NOBODY;
  // It is an order of this work: an older one of the talk only says what "it" is.
  if (!said.some((m) => m.isHere && m.id === own.message)) return NOT;
  const words = said.map((m) => m.text).join('\n');
  const which = whichOf(c, own, words);
  if (which !== null) return which === 'other' ? NOT : { answer: 'not', which };
  if (!installs.every((x) => isNamed(own, words, x))) return NOT;
  if (pays !== undefined && !isPaid(c, own, words)) return NOT;
  const isElsewhere = c.a.typed !== undefined || (c.a.labels.untrusted && goesOut(c));
  if (isElsewhere && !isPlaceNamed(c, words)) return NOT;
  if (hasRefused(c) || (c.sends && isSent(c, own.message))) return NOT;
  return { answer: 'ordered', message: own.message };
}

/** Everybody who gets something by it, or hears of it; of a routine also those to whom it is to send each time. */
export const peopleOf = (c: Case): string[] => {
  const now = [...c.recipients, ...(c.a.audience?.recipients ?? [])].map(({ handle }) => handle);
  const later = (c.a.standing ?? []).flatMap(({ people }) => people);
  return [...new Set([...now, ...later].map(handleOf))];
};

/** The whole address or name, not the end of a longer one. */
const stands = (words: string, name: string): boolean =>
  new RegExp(`(?<![\\p{L}\\p{N}._%+@/-])${RegExp.escape(name)}(?![\\p{L}\\p{N}_/-]|\\.\\p{L})`, 'iu').test(
    words,
  );

/** Null: everybody is the one they meant. Else two people who fit, or that somebody else is among them. */
function whichOf(c: Case, own: OwnOrder, words: string): Which | 'other' | null {
  const people = peopleOf(c);
  if (people.length === 0) return null;
  const whom = new Whom(c);
  const wrote = (c.a.repliedTo ?? []).map(handleOf);
  const meant = own.receivers
    .filter((said) => holds(words, said))
    .map((said) => ({ said, people: whom.meantBy(said) }));
  let which: Which | null = null;
  for (const who of people) {
    if (stands(words, who) || whom.isOwner(who)) continue;
    const mine = meant.filter((m) => m.people.some((p) => p.handles.includes(who)));
    if (mine.some((m) => m.people.length === 1)) continue;
    // "Reply to the plumber": nobody of that name is known, and this one wrote.
    const isOpen = meant.length === 0 || mine.length > 0 || meant.some((m) => m.people.length === 0);
    if (wrote.includes(who) && isOpen) continue;
    const [open] = mine;
    if (open === undefined) return 'other';
    which ??= { said: open.said, people: open.people.map(({ name, handles }) => ({ name, handles })) };
  }
  return which;
}

/** A place that is not the owner's own. Their calendar, lists, notes, files and home are, also where others can see them. */
const goesOut = (c: Case): boolean => {
  const { a } = c;
  if (peopleOf(c).length > 0 || a.kept !== undefined || a.pays !== undefined) return false;
  if (mcpServer(a.tool) !== null || siteOf(c) !== undefined) return true;
  if (a.audience?.group === true || a.audience?.public === true) return true;
  return c.account !== null && a.reach !== 'own' && !changesCalendar(a);
};
/** The service, the account or the site, by the name that the owner sees. */
function isPlaceNamed(c: Case, words: string): boolean {
  const label = mcpServer(c.a.tool) === null ? undefined : serverToolsRule()?.wordsOf(c.t, c.a.tool)?.label;
  const account =
    c.account === null
      ? undefined
      : c.t.prepare('SELECT label FROM accounts WHERE id = ?').get([c.account.id])?.['label'];
  return [label, account, siteOf(c)].some((x) => typeof x === 'string' && holds(words, x));
}
function siteOf({ a }: Case): string | undefined {
  const address = a.target['origin'] ?? a.target['url'];
  return typeof address === 'string'
    ? /^https?:\/\/(?:www\.)?([^/:]+)\.[^./:]+(?:[/:]|$)/.exec(address)?.[1]
    : undefined;
}

/** They named this very package, and no other version or manager than what would come. "18" is any 18. */
function isNamed({ packages = [] }: OwnOrder, words: string, { name, version, manager }: Installed): boolean {
  const said = packages.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (said === undefined || !stands(words, said.name)) return false;
  const number = said.version.replace(/^\D+/, '');
  if (said.version !== '' && !(holds(words, said.version) && `${version}.`.startsWith(`${number}.`)))
    return false;
  return said.manager === '' || said.manager.toLowerCase().includes(manager.toLowerCase());
}

/** Whom or what they pay, and how much, both stand in their own words. The reader alone never settles money. */
function isPaid({ a }: Case, own: OwnOrder, words: string): boolean {
  const { pays } = a;
  if (pays === undefined || own.sum === undefined || !holds(words, own.sum)) return false;
  return pays.names.some((name) => holds(words, name)) && isWithin(pays, own.sum, own.isMost === true);
}

const OF_WORK = 'run_id IN (SELECT id FROM runs WHERE root_id = ?)';
/** They have refused something of this work: what is tried again is not ordered any more. */
const hasRefused = (c: Case): boolean =>
  c.t
    .prepare(
      `SELECT 1 AS n FROM approvals WHERE decision IN ('deny', 'never')
         AND action_id IN (SELECT id FROM actions WHERE ${OF_WORK}) LIMIT 1`,
    )
    .get([c.run.rootId]) !== undefined;

/** By this message something has gone to these people already. */
function isSent(c: Case, message: string): boolean {
  const mine = peopleOf(c).sort().join('\n');
  return c.t
    .prepare(
      `SELECT facts FROM actions WHERE ${OF_WORK} AND id <> ? AND tool = ? AND operation = ?
         AND state IN ('dispatched', 'confirmed', 'unconfirmed') AND facts ->> '$.own.message' = ?`,
    )
    .all([c.run.rootId, c.a.actionId ?? '', c.a.tool, c.a.operation, message])
    .some((a) => {
      const { own } = JSON.parse(String(a['facts'])) as { own?: OwnOrder };
      return (own?.sentTo ?? []).join('\n') === mine;
    });
}

// -- Two who fit

export const WHICH = 'order.which';
/** They were asked that in this talk of late. If their answer did not tell them apart, a card does. */
export const wasAskedWhich = (c: Case): boolean =>
  c.t
    .prepare(
      `SELECT 1 AS n FROM policy_log l JOIN runs r ON r.id = l.run_id
       WHERE l.rule_id = ? AND r.thread_id = ? AND l.at >= ? LIMIT 1`,
    )
    .get([WHICH, c.run.threadId, c.now - BACK_MS]) !== undefined;
/** They said "yes, do it" where somebody asked for something while their app was closed. */
export const WHICH_ASKER =
  'something was asked in this talk while the app of the owner was closed, by them or by somebody else, and their last words do not say whether they mean that or what they asked for themself. Tell them in one short sentence what was asked then and ask whether they mean it, and do not do it before they have said so';
export const whichWords = ({ said, people }: Which): string =>
  `the owner said "${said}", and more than one person they know can be meant: ${people
    .map(({ name, handles }) => `${name} (${handles.join(', ')})`)
    .join(
      ' or ',
    )}. Ask them in one short sentence which one they mean, and do not do it before they have said so`;
