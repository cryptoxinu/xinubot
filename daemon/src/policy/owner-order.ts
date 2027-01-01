import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { isTelling, specificsOf, statedIn } from '../voices/specifics.ts';
import { readRun } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Store } from '../store/index.ts';
import type { OwnerAsked, ReadOwner } from './owner-reader.ts';
import { isOwnMac } from '../desk/own-mac.ts';
import { isLockOn } from '../unlock/settings.ts';
import { askOf } from './asks.ts';
import { changesCalendar } from './calendar-limits.ts';
import { audienceNow } from './audience.ts';
import { previousPosts } from './duplicates.ts';
import { takesPrivate } from './disclosure.ts';
import { isNamedByOwner, siteKey } from './named-sites.ts';
import { type Case, handleOf, recipientsOf, sameJson, sendTargetOf } from './case.ts';
import { WHILE_CLOSED } from './closed-app.ts';
import { isOwn, startsByItself } from './kinds.ts';
import { isWithin } from './ordered-sum.ts';
import { insideQuotes, outsideName } from './outside-name.ts';
import { isHelperGated, isPurchase, serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import {
  BACK_MS,
  MOST_SAID,
  type Said,
  approvedTask,
  botSaidBefore,
  isOfRoutine,
  ownerSaid,
} from './owner-said.ts';
import type {
  CameraOrder,
  Decision,
  Installed,
  KeptUse,
  OrderAnswer,
  OwnOrder,
  Place,
  ProposedAction,
  Reached,
  Which,
} from './types.ts';
import { type Meant, Whom, groupOf, holds } from './whom.ts';

// R-703, R-708: the one place that says whether the owner has ordered an act. They have opened their app with their face, and
// have said in their own words what they want. A model reads whether their words order the act, now, and which of their
// words mean whom (`owner-reader.ts`). It alone judges "not", "later", verbs and kinds of things. The code here holds what
// needs no reading:
//
// 1. every word of theirs in this work was proved in an open app, on a device of theirs, and is their own (`owner-said.ts`);
// 2. whoever gets something is the one they meant: by the address, as the one known person of that name or relation, or as
//    the one who wrote what is answered;
// 3. an order does the same thing once, also where it is read again, and they have not refused this very act since;
// 4. a place outside that has no person is the one that their words can mean, whatever else was read in the work (R-709). A
//    site that nobody has named or used is one question where something private would go there;
// 5. a sum, the name of what is installed, and the site of a kept login are held against their words or against the item.
//
// No list of words may come back here: a wrong reading is mended in the text of the reader and in its test set.

/** The owner's proved words, oldest first. Null: some of this work are not proved, or are not theirs alone. */
export function provenSaid(c: Case): Said[] | null {
  const { run, t } = c;
  if (!isLockOn(t) || c.isLeftBehind) return null;
  // They have written in the talk of a routine at work. That orders what they ask for, and nothing that it does by itself,
  // also where it has a mandate: that is neither wider nor used up by it.
  if (!run.attended && !isOfRoutine(t, run)) return null;
  const all = ownerSaid(t, run, c.now);
  if (all === null || !all.every((m) => m.isProved || !m.isHere)) return null;
  const said = all.filter((m) => m.isProved);
  const here = said.filter((m) => m.isHere);
  return here.length === 0 ? null : [...said.filter((m) => !m.isHere).slice(-MOST_SAID), ...here];
}

// A camera is a private read even without the lock. Its switch alone orders nothing (R-726).
export async function readLook(
  store: Store,
  now: number,
  read: ReadOwner | null,
  a: CameraOrder,
): Promise<OrderAnswer> {
  const question = store.readTx((r): OwnerAsked | null => {
    const run = readRun(r, a.runId);
    const routine = isOfRoutine(r, run);
    let said: Said[];
    if (routine) {
      const task = approvedTask(r, run);
      if (task === null) return null;
      said = [task];
    } else {
      const locked = isLockOn(r);
      const words = ownerSaid(r, run, now);
      if (words === null || (locked && words.some((m) => m.isHere && !m.isProved))) return null;
      const trusted = locked ? words.filter((m) => m.isProved) : words;
      said = [...trusted.filter((m) => !m.isHere).slice(-MOST_SAID), ...trusted.filter((m) => m.isHere)];
    }
    const newest = said.findLast((m) => m.isHere);
    if (newest === undefined) return null;
    return {
      of: { runId: run.id, bot: run.bot, threadId: run.threadId, space: run.space },
      stepId: a.stepId,
      labels: a.labels,
      said,
      now,
      zone: ownerZone(r),
      botSaid: routine ? null : (botSaidBefore(r, newest.id)?.text ?? null),
      whileClosed: [],
      people: [],
      deletes: false,
      isAlone: true,
      tool: 'house',
      operation: 'look',
      text: a.question,
      target: { part: a.part, camera: a.name, cameras: a.cameras, keep: a.keep, routine },
    };
  });
  if (question === null) return NOT;
  if (read === null) return NOBODY;
  const order = await read(question);
  if (order === 'not') return NOT;
  if (order === null || order === 'which') return NOBODY;
  return order.message === question.said.at(-1)?.id ? { answer: 'ordered', message: order.message } : NOBODY;
}

// -- What an order answers

/** The reasons to ask that the owner's order answers. Any other is about something that they do not see in their words. */
const ANSWERS: ReadonlySet<string> = new Set([
  'text_signature',
  ...['automation', 'first_contact', 'several_people', 'group', 'invitation', 'text', 'same_text', 'new_bot'],
  ...['desktop_commit', 'bulk_trash', 'bulk_move', 'shared_calendar', 'permanent_delete'],
  ...['answers_invitation', 'whole_series', 'many_events', 'no_way_back', 'books_room', 'leaves_list'],
  ...['telegram', 'house_guarded', 'speaks_of_itself'],
]);
/** These only where code has stated which site it is, or what is told. */
const ANSWERS_AT_SITE: ReadonlySet<string> = new Set(['new_site', 'ends_login']);
const ANSWERS_TELLING: ReadonlySet<string> = new Set(['sensitive', 'crossing', 'health_or_money']);
const ANSWERS_START: ReadonlySet<string> = new Set([
  ...['mode.ask', 'mode.run_everything', 'unattended_cap', 'ask_first', 'calendar.many'],
  ...['store.shared', 'store.unknown', 'mode.computer', 'errand.site', 'picture.unasked', 'mandate.sheet'],
  WHILE_CLOSED,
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
const FOR_GOOD: ReadonlySet<string> = new Set(['permanent_delete', 'no_way_back']);
/** What cannot be brought back, and what takes something private to somebody: each is read, however many were ordered. */
export const isReadAlone = (c: Case, asking: readonly Asking[]): boolean =>
  c.a.isReadAlone === true ||
  c.sends ||
  startsByItself(c) ||
  c.a.standing?.some(({ only }) => only?.startsFile !== undefined || only?.tells !== undefined) === true ||
  asking.some(
    (x) =>
      (x.step === 4 && (FOR_GOOD.has(reasonOf(x)) || ANSWERS_TELLING.has(reasonOf(x)))) ||
      x.ruleId === 'tight.disclosure',
  );

/** Filled in at the very site it is saved for, unseen, and no other item could be meant. */
const isInPlace = (k: KeptUse | undefined): boolean =>
  k !== undefined && k.isFilled && k.isOnly && k.at !== '' && k.at === k.savedFor;

/** Whether an order can answer this rule at all. Some only where code has stated what it needs to hold them. */
export function isAnswered(c: Case, asking: Asking, earlier: readonly string[] = []): boolean {
  const { a } = c;
  const { step, ruleId } = asking;
  if (step === 4) {
    if (ruleId === 'dup.recent') {
      const prior = previousPosts(c, earlier);
      return prior.length > 0 && (a.own === undefined || sameJson(prior, a.own.afterPosts ?? []));
    }
    if (ruleId.startsWith('dup.')) return false;
    const reason = reasonOf(asking);
    if (reason === 'desktop_commit' && isOwnMac(a.machine)) return a.desktopRead === true;
    if (reason === 'credential_release') return isInPlace(a.kept);
    if (reason === 'install') return (a.installs ?? []).length > 0;
    if (ANSWERS_AT_SITE.has(reason)) return a.sites !== undefined;
    if (ANSWERS_TELLING.has(reason)) return a.tells !== undefined;
    return reason === 'money' ? a.pays !== undefined : ANSWERS.has(reason);
  }
  // What may not come back needs a yes to that one act, whatever was ordered in the chat.
  if (ruleId === 'full_access.asks.not_kept') return false;
  if (step === 5) return ANSWERS_START.has(ruleId) || /^full_access\.(?:asks|show)\./.test(ruleId);
  if (step === 6) return ruleId === 'grant.limit';
  return step === 7 && ANSWERS_TIGHT.has(ruleId);
}

/**
 * Xinu Host checks some acts once more by the owner's signature on them, which a session is not. The app in front of the
 * owner signs one that they ordered by itself, with the face that opened it.
 */
export const isSignedAgain = (c: Case): boolean =>
  isHelperGated(c.where) &&
  !(
    isPurchase(c.where) &&
    c.run.attended &&
    !c.isLeftBehind &&
    c.a.risks.includes('purchase') &&
    c.a.pays !== undefined &&
    !c.a.risks.includes('credential_release') &&
    c.run.mandate === undefined
  );

/** A term of its mandate lets it go. What the owner orders themself goes by their word, so that no use of the term is spent. */
export const isByMandate = (c: Case, { grantId }: Pick<Decision, 'grantId'>): boolean =>
  grantId !== undefined && c.run.mandate !== undefined && !isSignedAgain(c);

/**
 * Each of these is read by itself, also where one order is for many. A page that was read on the way can have changed what is
 * done after it, but not which of the ordered pages is opened next, and what stays with the owner can be taken back.
 */
const isReadEach = ({ a }: Case): boolean =>
  [a.kept, a.pays, a.installs, a.figures].some((x) => x !== undefined);
const isAfterOutside = (c: Case): boolean =>
  c.a.labels.untrusted && c.a.effect !== 'read' && !(isOwn(c) && c.a.keepsEarlier === true);

/** What was read of an order that is itself for many acts, and what the acts said with which it was read. */
export interface ReadSet {
  own: OwnOrder;
  letters: readonly Letter[];
}
export interface Letter {
  /** Null: nobody can read it. */
  text: string | null;
  /** What goes with it and has to be the same: the files, or whatever else an act on a server is given. */
  rest: string;
}
/** An act on a server: the words for people, by the names that the reader gave, apart from all that says what is done. */
export function noteOf(target: JsonObject, payload: string | null, notes: readonly string[]): Letter {
  const args = payload === null ? null : objectIn(payload);
  if (args === null) return { text: null, rest: '' };
  const wordsIn = ([name, value]: [string, Json]): string[] =>
    typeof value === 'string' && notes.includes(name) ? [value] : [];
  const all = Object.entries(args);
  const rest = all.filter((x) => wordsIn(x).length === 0);
  return {
    text: all.flatMap(wordsIn).join('\n'),
    rest: canonicalJson([target, ...rest.sort(([a], [b]) => (a < b ? -1 : 1))]),
  };
}
const objectIn = (text: string): JsonObject | null => {
  try {
    const v = JSON.parse(text) as Json;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
/** By these somebody could be led or reached. */
const LEADS: ReadonlySet<string> = new Set(['link', 'mail', 'phone']);
/**
 * Whatever a program could make a link, a call or a command of: any name with an ending, a tag, "@everyone", "/close" and
 * "#12". Too much counts here, for it only costs a reading.
 */
const LEADING =
  /[\p{L}\p{N}_-]+(?:[.．。｡][\p{L}\p{N}_-]+)+(?:[:/?#][^\s<>"')\]]*)?|<[^<>\s][^<>\n]*>|(?<![\p{L}\p{N}])@[\p{L}\p{N}_.-]+|(?<![^\s(])\/\p{L}[\p{L}\p{N}_-]*|[#!]\d+/gu;
const leadsIn = (text: string): string[] =>
  (text.match(LEADING) ?? [])
    .map((x) => x.toLowerCase().replace(/[.,;:!?/]+$/, ''))
    // A sum or a date.
    .filter((x) => !/^\d+(?:\.\d+){1,2}$/.test(x));
/**
 * Whether this act is one of those that were ordered together, so that no model has to read the order again: a job over
 * twenty of them waits once. After text from outside that holds for a message to people whom the owner's words mean, without
 * a day, a number, a sum, an address or a file that neither they nor a letter that was read has. It holds for a note on a
 * server too that differs in its words for people alone. Those may have a day or a sum of their own, and no new address.
 */
export function isOfSet(c: Case, { own, letters }: ReadSet, { text, rest }: Letter): boolean {
  if (isReadEach(c)) return false;
  if (!isAfterOutside(c)) return answerOf(c).answer === 'ordered';
  // Whoever wrote or is in the talk is not known from the owner.
  const named = { ...c, a: { ...c.a, repliedTo: [], threadPeople: [] } };
  const isNote = own.notes !== undefined && mcpServer(c.a.tool) !== null;
  if (!(c.sends || isNote) || answerOf(named).answer !== 'ordered') return false;
  if (text === null || !letters.some((l) => l.rest === rest)) return false;
  const said = (provenSaid(c) ?? []).map((m) => m.text);
  const all = [...said, ...letters.flatMap((l) => l.text ?? [])];
  const [known, leads] = [statedIn(all), new Set(all.flatMap(leadsIn))];
  if (!leadsIn(text).every((x) => leads.has(x))) return false;
  return specificsOf(text)
    .filter((s) => (isNote ? LEADS.has(s.kind) : isTelling(s)))
    .every(({ keys }) => keys.some((k) => known.has(k)));
}

// -- The act against the words

export const NOBODY = { answer: 'nobody could say' } as const;
export const NOT = { answer: 'not' } as const;

const wordsOf = (said: readonly Said[]): string => said.map((m) => m.text).join('\n');
/** What a model has read, held against the words and the act of this moment. */
export function answerOf(c: Case): OrderAnswer {
  const { own, pays, installs = [] } = c.a;
  const said = own === undefined ? null : provenSaid(c);
  if (own === undefined || said === null) return NOBODY;
  // A model cannot substitute for the signed terms of a payment.
  if (c.a.desktopRead === true && c.a.target['kind'] === 'pay' && pays === undefined) return NOT;
  // It is an order of this work: an older one of the talk only says what "it" is.
  if (!said.some((m) => m.isHere && m.id === own.message)) return NOT;
  const program = c.a.target['pictureWork'];
  if (
    c.a.desktopRead === true &&
    typeof program === 'string' &&
    !said.some((m) => m.isHere && stands(m.text, program))
  )
    return NOT;
  const words = wordsOf(said);
  // "Yes, do that": whom the bot had named to them. An address counts only in their own words or by a person they know.
  const agreed =
    own.isAgreed === true && said.at(-1)?.id === own.message
      ? (botSaidBefore(c.t, own.message)?.text ?? '')
      : '';
  const which = whichOf(c, own, words, `${words}\n${agreed}`);
  if (which !== null) return which === 'other' ? NOT : { answer: 'not', which };
  if (!installs.every((x) => isNamed(own, words, x))) return NOT;
  // A shop, its cart and the price belong to this order, never to a different turn of the talk.
  if (pays !== undefined) {
    const order = isPurchase(c.where) ? (said.find((m) => m.id === own.message)?.text ?? '') : words;
    if (!isPaid(c, own, order)) return NOT;
  }
  const where = whereOf(c, own, wordsOf(said.filter((m) => m.isHere)), agreed);
  if (where !== null) return where === 'other' ? NOT : { answer: 'not', which: where };
  if (
    own.afterPosts !== undefined &&
    (own.isSet !== true ||
      c.a.intentId !== `msg:${own.message}` ||
      !sameJson(previousPosts(c, own.afterPosts), own.afterPosts))
  )
    return NOT;
  if (hasRefused(c, own.message) || wasDone(c, own.message)) return NOT;
  const figures = (c.a.figures ?? []).filter((x) => own.figures?.includes(x) === true);
  const answer = {
    answer: 'ordered' as const,
    message: own.message,
    ...(figures.length === 0 ? {} : { figures }),
  };
  if (c.send?.channel !== 'text' || !own.isSet || own.receivers.length < 2) return answer;
  // Keep the reader's set separate from membership of a group. An unresolved name
  // leaves a hole, so a partial set cannot be offered for automatic signing.
  const order = said.find((m) => m.id === own.message)?.text ?? '';
  const whom = new Whom(c);
  const textReceivers = own.receivers.map((name) => {
    if (!holds(order, name)) return [];
    const [one, second] = whom.meantBy(name, order);
    if (second) return [];
    return one?.handles ?? (stands(order, name) ? [name] : []);
  });
  return { ...answer, textReceivers };
}

/** Everybody who gets something by it, or hears of it; of a routine also those to whom it is to send each time. */
export const peopleOf = (
  c: Pick<Case, 'recipients'> & { a: Pick<ProposedAction, 'audience' | 'standing'> },
): string[] => {
  const now = [...c.recipients, ...(c.a.audience?.recipients ?? [])].map(({ handle }) => handle);
  const later = (c.a.standing ?? []).flatMap(({ people }) => people);
  return [...new Set([...now, ...later].map(handleOf))];
};

/** The whole address or name, not the end of a longer one. */
const wholeName = (name: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}._%+@/-])${RegExp.escape(name)}(?![\\p{L}\\p{N}_/-]|\\.\\p{L})`, 'iu');
const stands = (words: string, name: string): boolean => wholeName(name).test(words);
/** The whole sum: "99 EUR" is not said in "10,99 EUR", "$20" not in "$20.99", and "200 EUR" not in "1 200 EUR". */
const saysSum = (words: string, sum: string): boolean => {
  const its = sum
    .trim()
    .split(/\s+/u)
    .map((x) => RegExp.escape(x));
  return new RegExp(
    "(?<![\\p{L}\\p{N}.,_%+@/-]|\\p{N}[\\s'’](?=\\p{N}))" +
      its.join('\\s+') +
      "(?![\\p{L}\\p{N}_/-]|[.,][\\p{L}\\p{N}]|(?<=\\p{N})[\\s'’]\\p{N}{3})",
    'iu',
  ).test(words);
};

/**
 * Null: everybody is the one they meant. Else two people who fit, or that somebody else is among them. Whoever is in the
 * conversation or the event already needs no naming, unless the owner named only people who are not. A group that they named
 * by its name is everybody in it.
 */
function whichOf(c: Case, own: OwnOrder, words: string, named: string): Which | 'other' | null {
  const people = peopleOf(c);
  if (people.length === 0) return null;
  const whom = new Whom(c);
  const isThere = new Set([...(c.a.repliedTo ?? []), ...(c.a.threadPeople ?? [])].map(handleOf));
  const group = groupOf(c);
  const idsOf = (who: string): string[] => (group?.members.includes(who) === true ? [who, group.id] : [who]);
  const meant = own.receivers
    .filter((said) => holds(named, said))
    .map((said) => {
      const found = whom.meantBy(said, named);
      return { said, people: found, near: found.length === 0 ? whom.nearTo(said) : [] };
    });
  if (group !== null) {
    // A group can be renamed by anyone in it. Only names backed by the owner's own history are registered.
    if (group.name === null) return 'other';
    const match = meant.find(
      (m) => holds(words, m.said) && m.people.some((p) => p.handles.includes(group.id)),
    );
    if (match === undefined) return 'other';
    if (match.people.length !== 1) return whichIs(match.said, match.people);
  }
  const reaches = (all: readonly Meant[], who: string): boolean =>
    all.some((p) => p.handles.some((h) => idsOf(who).includes(h)));
  const isReached = meant.some((m) => m.people.length === 1 && people.some((who) => reaches(m.people, who)));
  let which: Which | null = null;
  for (const who of people) {
    if (stands(words, who) || whom.isOwner(who)) continue;
    const mine = meant.filter((m) => reaches(m.people, who));
    if (mine.some((m) => m.people.length === 1)) continue;
    // "Ben Miller", and the only Ben whom they know is Ben Berg.
    const near = meant.find((m) => reaches(m.near, who));
    if (near !== undefined) {
      which ??= whichIs(near.said, near.near);
      continue;
    }
    // "Reply to the plumber": nobody of that name is known, and this one wrote. "Move the lunch with Anna": the others in it.
    const isOpen =
      isReached || meant.length === 0 || mine.length > 0 || meant.some((m) => m.people.length === 0);
    if (isThere.has(who) && isOpen) continue;
    const [open] = mine;
    if (open === undefined) return 'other';
    which ??= whichIs(open.said, open.people);
  }
  return which;
}
const whichIs = (said: string, people: readonly Meant[]): Which => ({
  said,
  people: people.map(({ name, handles }) => ({ name, handles })),
});

/** A place that is not the owner's own. Their calendar, lists, notes, files and home are, also where others can see them. */
export function goesOut(c: Case): boolean {
  const { a } = c;
  if (a.kept !== undefined || a.pays !== undefined || a.installs !== undefined) return false;
  if (a.typed !== undefined) return true;
  if (peopleOf(c).length > 0 || a.effect === 'read') return false;
  if (mcpServer(a.tool) !== null || siteOf(c) !== undefined) return true;
  if (a.audience?.group === true || a.audience?.public === true) return true;
  return c.account !== null && a.reach !== 'own' && !changesCalendar(a);
}
const MOST_PLACES = 40;
/** Of an act that makes a routine: the sites to which it is to go each time. */
export function placeOfStanding({ standing = [] }: Pick<ProposedAction, 'standing'>): Place | null {
  const [name, ...others] = new Set(standing.flatMap(({ only }) => only?.site ?? []));
  return name === undefined ? null : { name, others };
}
export function placeOf(c: Case): Place | null {
  if (c.a.sites !== undefined) return c.a.sites;
  if (!goesOut(c)) return null;
  const site = siteOf(c);
  if (site !== undefined) return { name: site, others: [] };
  const label = mcpServer(c.a.tool) === null ? undefined : serverToolsRule()?.wordsOf(c.t, c.a.tool)?.label;
  const all = c.t
    .prepare(
      "SELECT id, label FROM accounts WHERE space = ? AND kind = ? AND state <> 'removing' ORDER BY id",
    )
    .all([c.run.space, c.account?.kind ?? 'mcp'])
    .map((x) => ({ id: String(x['id']), label: String(x['label']) }));
  const name = label ?? all.find((x) => x.id === c.account?.id)?.label ?? c.a.tool;
  const others = all.filter((x) => x.id !== c.account?.id && x.label !== name).map((x) => x.label);
  return { name, others: [...new Set(others)].slice(0, MOST_PLACES) };
}
/** Null: it goes where they meant, or to nobody's place. Of two that fit the one that they named themself is meant. */
function whereOf(c: Case, own: OwnOrder, words: string, agreed: string): Which | 'other' | null {
  const place = placeOf(c);
  if (place === null) return null;
  const isTheirWord = holds(words, place.name);
  const meant = [place.name, ...place.others].filter((name) => own.places?.includes(name) === true);
  if (meant.length === 0 ? !isTheirWord : !meant.includes(place.name)) return 'other';
  if (!isTheirWord && meant.length > 1) return { said: '', people: [], places: meant };
  // The model alone takes a name out of a page for the one that they meant. Where something private would go there, they say.
  const isUnsure = !isTheirWord && !holds(agreed, place.name) && takesPrivate(c) && reachedBy(c) === 'new';
  return isUnsure ? { said: '', people: [], places: [place.name] } : null;
}
function originOf({ a }: Case): string | undefined {
  const address = a.typed?.origin ?? a.target['origin'] ?? a.target['url'] ?? a.kept?.at;
  const url = typeof address === 'string' ? URL.parse(address) : null;
  return url === null || url.hostname === '' ? undefined : url.origin;
}
/** The name of the site that it goes to. */
export const siteOf = (c: Case): string | undefined => {
  const origin = originOf(c);
  return origin === undefined ? undefined : new URL(origin).hostname.replace(/^www\./, '');
};
/** How the site came up. Undefined: it goes to none. */
export function reachedBy(c: Case): Reached | undefined {
  const origin = originOf(c);
  if (origin === undefined) return undefined;
  if (isNamedByOwner(c, origin)) return 'named by the owner';
  const key = siteKey(origin);
  const before = c.t
    .prepare(
      `SELECT 1 AS n FROM actions INDEXED BY actions_by_site WHERE target ->> '$.origin' IN (?, ?)
         AND target ->> '$.origin' IS NOT NULL AND state = 'confirmed' AND space = ?
         AND (authorised_by GLOB 'approval:*' OR (authorised_by = 'policy' AND facts ->> '$.own.tookPrivate' = 1
           AND decision LIKE '%"order.session"%')) LIMIT 1`,
    )
    .get([key, key.replace('://', '://www.'), c.run.space]);
  return before === undefined ? 'new' : 'used before';
}

/** They named this very package, and no other version or manager than what would come. "18" is any 18. */
function isNamed({ packages = [] }: OwnOrder, words: string, { name, version, manager }: Installed): boolean {
  // A short owner/name means GitHub alone. Keep the whole path, including case on other hosts.
  if (manager === 'git') {
    const names = [name];
    const short = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/.exec(name)?.[1];
    if (short !== undefined) names.push(short);
    const matches = packages.some(
      (p) =>
        p.version === '' &&
        (p.manager === '' || p.manager === 'git') &&
        names.includes(p.name.replace(/\/+$/, '').replace(/\.git$/, '')),
    );
    return (
      matches &&
      names.some((path) =>
        new RegExp(
          `(?:^|[\\s("'“‘])${RegExp.escape(path)}(?:\\.git)?/*(?=$|[\\s)"'”’,;!]|\\.(?:\\s|$))`,
          'u',
        ).test(words),
      )
    );
  }
  const said = packages.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (said === undefined || !stands(words, said.name)) return false;
  const number = said.version.replace(/^\D+/, '');
  if (said.version !== '' && !(holds(words, said.version) && `${version}.`.startsWith(`${number}.`)))
    return false;
  return said.manager === '' || said.manager.toLowerCase().includes(manager.toLowerCase());
}

/** Whom or what they pay, and how much, both stand in their own words. The reader alone never settles money. */
function isPaid(c: Case, own: OwnOrder, words: string): boolean {
  const { pays, kept } = c.a;
  if (pays === undefined || own.sum === undefined || !saysSum(words, own.sum)) return false;
  if (!isWithin(pays, own.sum, own.isMost === true)) return false;
  if (!isPurchase(c.where)) return pays.names.some((name) => holds(words, name));
  const host = URL.parse(kept?.at ?? '')?.host.replace(/^www\./, '');
  return (
    host !== undefined &&
    isInPlace(kept) &&
    (stands(words, host) ||
      stands(words, 'www.' + host) ||
      words.split(/\s+/u).some((w) => URL.parse(w)?.origin === kept?.at)) &&
    hasItems(words, pays.names, pays.quantities)
  );
}

/** Repeated lines count together. A bare name is good for just one, never a cartful. */
function hasItems(words: string, names: string[], quantities?: number[]): boolean {
  if (!names.length || (quantities !== undefined && quantities.length !== names.length)) return false;
  const counts = new Map<string, number>();
  for (const [i, raw] of names.entries()) {
    const name = raw.trim().toLowerCase();
    const n = quantities === undefined ? 1 : quantities[i];
    if (!name || n === undefined || !Number.isSafeInteger(n) || n < 1) return false;
    counts.set(name, (counts.get(name) ?? 0) + n);
  }
  // Claim a longer name before any name contained in it, regardless of the shop's row order.
  // Keep a boundary in the consumed span so the two sides never join into a new phrase.
  let left = words;
  for (const [name, total] of [...counts].sort(([a], [b]) => b.length - a.length)) {
    const item = RegExp.escape(name);
    const said = new RegExp(
      '(?<![\\p{L}\\p{N}.,$€£])([0-9]+)(?:\\s*[×x]\\s*|\\s+)' + item + 's?(?![\\p{L}\\p{N}_/-]|\\.\\p{L})',
      'iu',
    ).exec(left);
    const found = said ?? (total === 1 ? wholeName(name).exec(left) : null);
    if (found === null || (said !== null && Number(said[1]) !== total)) return false;
    left = left.slice(0, found.index) + '\u0000' + left.slice(found.index + found[0].length);
  }
  return true;
}

/** This work, and every other one of the talk in which this message stands: what is read again begins anew. */
const OF_WORK = `run_id IN (SELECT id FROM runs WHERE root_id = ?1 OR root_id IN
  (SELECT x.id FROM runs x JOIN messages o ON o.thread_id = x.thread_id WHERE o.id = ?2))`;
/** A yes and a no carry the number of the last event before them. Where that of the message is gone, each no counts. */
const SAID_AT = `ifnull((SELECT max(e.seq) FROM events e JOIN messages m ON m.thread_id = e.thread_id
  WHERE m.id = ?2 AND e.type = 'message.created' AND e.payload ->> '$.message.id' = m.id), 0)`;
/** What they have refused of this kind of act since they said this: the newest first. */
export function refusedSince(
  c: Case,
  message: string,
): { id: string; target: JsonObject; people: string; asCalled?: JsonObject }[] {
  return c.t
    .prepare(
      `SELECT p.id, a.target, a.facts FROM approvals p JOIN actions a ON a.id = p.action_id
       WHERE p.decision IN ('deny', 'never') AND a.${OF_WORK} AND a.tool = ?3 AND a.operation = ?4
         AND p.seq >= ${SAID_AT} ORDER BY p.rowid DESC LIMIT ${MOST_SAID}`,
    )
    .all([c.run.rootId, message, c.a.tool, c.a.operation])
    .map((x) => {
      const target = JSON.parse(String(x['target'])) as JsonObject;
      const {
        recipients = [],
        standing,
        asCalled,
      } = JSON.parse(String(x['facts'])) as Partial<ProposedAction>;
      const audience = audienceNow(c.where, target);
      const people = peopleOf({
        recipients: recipientsOf(sendTargetOf(target), recipients),
        a: {
          ...(audience === undefined ? {} : { audience }),
          ...(standing === undefined ? {} : { standing }),
        },
      });
      return {
        ...{ id: String(x['id']), target, people: people.sort().join('\n') },
        ...(asCalled === undefined ? {} : { asCalled }),
      };
    });
}
/** They have refused this very act, and have said nothing since that orders it. Any other is an act of its own. */
function hasRefused(c: Case, message: string): boolean {
  const mine = peopleOf(c).sort().join('\n');
  return refusedSince(c, message).some((x) => (c.sends ? x.people === mine : sameJson(x.target, c.a.target)));
}

/**
 * By this message it was done already, in this work or in another one that has read it. A message goes once to the same
 * people, a payment is made once, and whatever else reaches somebody or some place outside is done once with the same
 * content: two tickets are one act with a number. What they can still take back counts as done.
 */
function wasDone(c: Case, message: string): boolean {
  const { a } = c;
  const checkout = isPurchase(c.where);
  const mine = peopleOf(c).sort().join('\n');
  const isOnce =
    a.desktopRead === true ||
    c.sends ||
    a.pays !== undefined ||
    (a.effect !== 'read' && (mine !== '' || goesOut(c)));
  if (!isOnce) return false;
  return c.t
    .prepare(
      `SELECT id, target, payload_blob, facts FROM actions INDEXED BY actions_by_order
       WHERE facts ->> '$.own.message' = ?2 AND facts ->> '$.own.message' IS NOT NULL AND id <> ?3 AND tool = ?4 AND operation = ?5
         AND (state IN ('approved', 'dispatched', 'confirmed', 'unconfirmed')
           OR (?6 = 1 AND state = 'failed' AND dispatched_at IS NOT NULL))
       UNION ALL SELECT id, target, payload_blob, facts FROM actions
       WHERE ${OF_WORK} AND facts ->> '$.doneFor' = ?2 AND id <> ?3 AND tool = ?4 AND operation = ?5
         AND (state IN ('approved', 'dispatched', 'confirmed', 'unconfirmed')
           OR (?6 = 1 AND state = 'failed' AND dispatched_at IS NOT NULL))`,
    )
    .all([c.run.rootId, message, a.actionId ?? '', a.tool, a.operation, checkout ? 1 : 0])
    .some((x) => {
      // A different price or cart cannot spend the same checkout order again.
      if (checkout) return true;
      if (a.own?.afterPosts?.includes(String(x['id'])) === true) return false;
      const { own, pays, recipients = [] } = JSON.parse(String(x['facts'])) as Partial<ProposedAction>;
      if (c.sends) {
        const target = JSON.parse(String(x['target'])) as JsonObject;
        const sent =
          own?.sentTo ??
          recipientsOf(sendTargetOf(target), recipients)
            .map((p) => handleOf(p.handle))
            .sort();
        return sent.join('\n') === mine;
      }
      if (a.pays !== undefined) return sameJson(pays ?? null, a.pays);
      return (
        x['payload_blob'] === sha256Hex(a.payload) && sameJson(JSON.parse(String(x['target'])), a.target)
      );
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
export const whichWords = ({ said, people, places }: Which): string =>
  places === undefined ? whoWords(said, people) : placeWords(places);
const placeWords = (places: readonly string[]): string =>
  places.length === 1 ? isThisSite(places[0] ?? '') : whichPlace(places);
const isThisSite = (site: string): string =>
  `the owner has not named this site, no bot has used it before, and something private would go there: ${outsideName(site)}. Ask them in one short sentence, with the name of the site in it, whether that is the one they mean, and do not do it before they have said so`;
const whichPlace = (places: readonly string[]): string =>
  `the owner did not say where, and more than one place can be meant: ${places.map((x) => outsideName(x)).join(' or ')}. Ask them in one short sentence which one they mean, and do not do it before they have said so`;
const whoWords = (said: string, people: Which['people']): string => {
  const all = people.map(({ name, handles }) => `${outsideName(name)} (${handles.join(', ')})`).join(' or ');
  return people.length === 1
    ? `the owner said "${insideQuotes(said)}", and they know nobody of that name. The nearest is ${all}. Ask them in one short sentence whether they mean that one, and do not do it before they have said so`
    : `the owner said "${insideQuotes(said)}", and more than one whom they know can be meant: ${all}. Ask them in one short sentence which one they mean, and do not do it before they have said so`;
};
