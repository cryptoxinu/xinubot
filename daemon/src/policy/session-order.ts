import type { MessageBlock } from '@xinu/proto';
import { isReserved, isUnsaid } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { atReset } from '../engine/rows.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import { askOf } from './asks.ts';
import { isLockOn } from '../unlock/settings.ts';
import { type Case, handleOf } from './case.ts';
import { isKnown } from './correspondents.ts';
import { isOwn } from './kinds.ts';
import { folded } from './ordered-words.ts';
import { isHelperGated, serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import { isFromOwner } from './steps.ts';
import type { SessionOrder } from './types.ts';

// R-703: the owner has opened their app with their face, and has said in their own words what they want. Then nothing asks
// them for it again. A model reads which act their words order, and never sees a word of anybody else but the act itself;
// it allows nothing alone. The code here holds the act against their words:
//
// - every word of theirs in this work was proved in an open session, on a device of theirs, and none of it was forwarded;
// - the word that says what to do is there, is of the right kind for a send or a deletion, and no "not", "later", "ask me
//   first" or question stands with it;
// - whoever gets something is named by them: by the whole address, by a name that one known person has, or as the one who
//   wrote what is answered;
// - where somebody else had a word in the work, whatever reaches others and has no person is named by its place;
// - a send goes once for each order.
//
// Whatever fails one of these asks, as before. What is always asked, and what is never allowed, stays so.

export interface Said {
  id: string;
  text: string;
  /** It is of this work, and not of the talk before it. */
  isHere: boolean;
}
/** So far back in the talk "send it" may point. */
const BACK_MS = 24 * 60 * 60_000;
const MOST = 10;

/** The owner's proven words, oldest first. Null: some of this work are not proven, or are not theirs alone. */
export function provenSaid(c: Case): Said[] | null {
  const { run, t } = c;
  if (!isLockOn(t)) return null;
  if (!run.attended || c.isLeftBehind || run.mandate !== undefined || !isFromOwner(t, run)) return null;
  const rows = t
    .prepare(
      `SELECT m.id, m.blocks, m.source, m.proof, m.run_id IN (?1, ?2) AS here,
         (m.proof GLOB 'session:*' OR m.proof GLOB 'held:*') AS proven, d.state = 'enrolled' AND d.is_owners = 1 AS theirs
       FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND (m.run_id IN (?1, ?2) OR (m.thread_id = ?3 AND m.created_at >= ?4
         AND m.n > ${atReset('?3')} AND m.n < (SELECT max(n) FROM messages WHERE run_id = ?2 AND role = 'owner')))
       ORDER BY m.n DESC LIMIT 200`,
    )
    .all([run.id, run.rootId, run.threadId, c.now - BACK_MS])
    .reverse();
  // What came while the app was closed is no order. Beside it each act with weight needs one of these (`while_closed`).
  const here = rows.filter((m) => m['here'] === 1 && !String(m['proof']).startsWith('closed:'));
  const isProven = (m: (typeof rows)[number]): boolean =>
    m['proven'] === 1 && m['theirs'] === 1 && m['source'] === 'owner';
  if (here.length === 0 || !here.every(isProven)) return null;
  const said = rows.filter(isProven).flatMap((m): Said[] => {
    const parts = saidIn(messageParts(JSON.parse(String(m['blocks'])) as MessageBlock[]));
    // What was pasted or forwarded is no word of theirs, so only what they typed or spoke counts.
    const text = parts.flatMap(({ by, text }) => (by === 'owner' ? [text] : [])).join('\n');
    return text.trim() === '' ? [] : [{ id: String(m['id']), text, isHere: m['here'] === 1 }];
  });
  return said.some((m) => m.isHere) ? said.slice(-MOST) : null;
}

// -- What an order answers

/** The reasons to ask that the owner's order answers. Any other is about something that they do not see in their words. */
const ANSWERS: ReadonlySet<string> = new Set([
  ...['automation', 'first_contact', 'several_people', 'group', 'invitation', 'text', 'same_text', 'new_bot'],
  ...['desktop_commit', 'bulk_trash', 'bulk_move', 'shared_calendar', 'permanent_delete'],
  ...['answers_invitation', 'whole_series', 'many_events', 'no_way_back', 'books_room', 'leaves_list'],
  'while_closed',
]);
const ANSWERS_START: ReadonlySet<string> = new Set([
  ...['mode.ask', 'mode.run_everything', 'ask_first', 'calendar.many'],
  ...['store.shared', 'store.unknown'],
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

/** Whether an order can answer this rule at all. */
export function isAnswered(asking: Asking): boolean {
  const { step, ruleId } = asking;
  if (step === 4) return !ruleId.startsWith('dup.') && ANSWERS.has(reasonOf(asking));
  if (step === 5) return ANSWERS_START.has(ruleId) || /^full_access\.(?:asks|show)\./.test(ruleId);
  if (step === 6) return ruleId === 'grant.limit';
  return step === 7 && ANSWERS_TIGHT.has(ruleId);
}

/** A text of Apple Messages is checked once more by Xinu Host, by the owner's signature on it, which a session is not. */
export const mayBeSessionOrder = (c: Case): boolean => !isHelperGated(c.where);

// -- The words

const list = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));
const SENDS = list(`
  send sending mail email e-mail message text write reply answer respond tell let inform forward share invite post ping notify
  ask remind say thank confirm accept decline rsvp drop shoot give pass submit cancel wish congratulate apologise apologize
`);
const REPLIES = list('reply answer respond tell write say thank confirm accept decline let send ask');
const DELETES = list(`
  delete deleting remove clear trash erase empty purge wipe throw bin discard drop cancel unsubscribe clean rid kill
`);

const NOT = /(?<!\p{L})(?:not|never|no longer|without|cannot|stop)(?!\p{L})|n['’]t(?!\p{L})/iu;
const NO_REFUSAL =
  /(?:do not|don['’]t|never) (?:forget|hesitate|worry)|why (?:not|don['’]t you)|if not|no (?:rush|hurry|problem)|(?:can|could|would|will|won)(?:['’]t| not)? you/giu;
/** "Did you send it?" asks. "Can you send it?" orders. */
const ASKS =
  /^\s*(?:(?:and|but|so|ok|okay|hey)[\s,]+)*(?:why|who|what|when|where|which|how|did|has|have|had|is|are|was|were|does|should|shall)(?!\p{L}).*\?\s*$/isu;
const FILE_WORDS =
  /(?<!\p{L})(?:attach\p{L}*|files?|photos?|pictures?|images?|documents?|docs?|pdfs?|sheets?|spreadsheets?|slides?|decks?|presentations?|invoices?|receipts?|reports?|tickets?|contracts?|scans?|screenshots?|recordings?|videos?|songs?|cv|r[eé]sum[eé]|letter|form|drawing|plan)(?!\p{L})/iu;

/** The sentence in which a quotation stands. */
function sentenceOf(text: string, quoted: string): string | null {
  const at = text.toLowerCase().indexOf(quoted.toLowerCase());
  if (at < 0) return null;
  // Whole words: "resend" is no "send".
  if (/\p{L}/u.test(text[at - 1] ?? '') || /\p{L}/u.test(text[at + quoted.length] ?? '')) return null;
  const before = text.slice(0, at);
  const from = Math.max(...['. ', '! ', '? ', '\n'].map((x) => before.lastIndexOf(x))) + 1;
  const rest = text.slice(at + quoted.length);
  const end = /[.!?](?=\s|$)|\n/.exec(rest);
  return text.slice(from, at + quoted.length + (end === null ? rest.length : end.index + 1)).trim();
}

/** The order that a model has read, held against the words and the act of this moment. Null: it is none. */
export function sessionOrderOf(c: Case, asking: readonly Asking[]): SessionOrder | null {
  const { own } = c.a;
  if (own?.time !== 'now' || !mayBeSessionOrder(c)) return null;
  const said = provenSaid(c);
  const at = said?.findIndex((m) => m.id === own.message) ?? -1;
  const message = said?.[at];
  // It is an order of this work: an older one of the talk only says what "it" is.
  if (said === null || message?.isHere !== true) return null;
  const people = peopleOf(c);
  const since = said.slice(at).map((m) => m.text);
  if (since.some((text) => isReserved(text) || holdsBack(text, people))) return null;
  const sentence = sentenceOf(message.text, own.act);
  if (sentence === null || own.act.trim() === '') return null;
  if (NOT.test(sentence.replace(NO_REFUSAL, '')) || ASKS.test(sentence) || isUnsaid(sentence)) return null;
  if (!isRightWord(c, asking, own.act)) return null;
  const words = said.map((m) => m.text).join('\n');
  if (!people.every((who) => isNamed(c, who, own, words))) return null;
  if ((c.send?.attachments.length ?? 0) > 0 && !FILE_WORDS.test(words)) return null;
  // Somebody else had a word in this work, so a place that others see is named by the owner, as a person is.
  if (people.length === 0 && c.a.labels.untrusted && !isOwn(c) && !isPlaceNamed(c, words)) return null;
  // More text for a page than a bot may write by itself goes to a site that they have named.
  if (c.a.typed !== undefined && !isPlaceNamed(c, words)) return null;
  if (hasRefused(c) || (c.sends && isSent(c, own.message))) return null;
  return { message: own.message, act: own.act, receivers: own.receivers, time: 'now' };
}

const isRightWord = (c: Case, asking: readonly Asking[], act: string): boolean => {
  const words = act.toLowerCase().split(/\s+/);
  const has = (all: ReadonlySet<string>): boolean => words.some((w) => all.has(w));
  if (c.sends) return has(SENDS);
  return deletes(asking) ? has(DELETES) : true;
};

/** Everybody who gets something by it, or hears of it; of a routine also those to whom it is to send each time. */
export const peopleOf = (c: Case): string[] => {
  const now = [...c.recipients, ...(c.a.audience?.recipients ?? [])].map(({ handle }) => handle);
  const later = (c.a.standing ?? []).flatMap(({ people }) => people);
  return [...new Set([...now, ...later].map(handleOf))];
};

function isNamed(c: Case, who: string, own: SessionOrder, words: string): boolean {
  // The whole address, not the end of a longer one.
  if (
    new RegExp(`(?<![\\p{L}\\p{N}._%+-])${RegExp.escape(who)}(?![\\p{L}\\p{N}_-]|\\.\\p{L})`, 'iu').test(
      words,
    )
  )
    return true;
  const wrote = (c.a.repliedTo ?? []).map(handleOf);
  if (
    wrote.includes(who) &&
    own.act
      .toLowerCase()
      .split(/\s+/)
      .some((w) => REPLIES.has(w))
  )
    return true;
  return own.receivers.some((name) => holds(words, name) && isOnly(c, name, who));
}
const holds = (text: string, part: string): boolean => {
  const [all, one] = [` ${plain(text)} `, plain(part)];
  return one !== '' && all.includes(` ${one} `);
};
const plain = (text: string): string =>
  folded(text)
    .replaceAll(/['’]s(?!\p{L})/gu, '')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Whether this name stands for one person here, and this is an address of theirs. A person whom only a mail or a page has
 * brought up can be called like a friend, so such a one counts only where the owner has written to that address before.
 */
function isOnly(c: Case, name: string, who: string): boolean {
  const wanted = plain(name);
  const found = c.t
    .prepare(
      `SELECT id, name, card_names, handles, origin, labels FROM entities
       WHERE space = ? AND merged_into IS NULL AND kind IN ('person', 'org', 'channel')`,
    )
    .all([c.run.space])
    .filter((e) => {
      const cards = Object.values(JSON.parse(String(e['card_names'])) as Record<string, unknown>);
      return [String(e['name']), ...cards.filter((n) => typeof n === 'string')].some((n) => holds(n, wanted));
    });
  const [one] = found;
  if (one === undefined || found.length > 1) return false;
  const handles = (JSON.parse(String(one['handles'])) as unknown[]).flatMap((h) => {
    if (typeof h === 'string') return [handleOf(h)];
    const { value, handle } = (h ?? {}) as { value?: unknown; handle?: unknown };
    const text = value ?? handle;
    return typeof text === 'string' ? [handleOf(text)] : [];
  });
  if (!handles.includes(who)) return false;
  const isOurs =
    one['origin'] !== 'untrusted' &&
    (JSON.parse(String(one['labels'])) as { untrusted?: boolean }).untrusted !== true;
  return isOurs || c.recipients.some((p) => handleOf(p.handle) === who && isKnown(c.t, p.account, p.handle));
}

/** The service, the account or the site, by the name that the owner sees. */
function isPlaceNamed(c: Case, words: string): boolean {
  const label = mcpServer(c.a.tool) === null ? undefined : serverToolsRule()?.wordsOf(c.t, c.a.tool)?.label;
  const account =
    c.account === null
      ? undefined
      : c.t.prepare('SELECT label FROM accounts WHERE id = ?').get([c.account.id]);
  const address = c.a.target['origin'] ?? c.a.target['url'];
  const site =
    typeof address === 'string'
      ? /^https?:\/\/(?:www\.)?([^/:]+)\.[^./:]+(?:[/:]|$)/.exec(address)?.[1]
      : undefined;
  return [label, account?.['label'], site].some((x) => typeof x === 'string' && holds(words, x));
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
      const { own } = JSON.parse(String(a['facts'])) as { own?: { sentTo?: string[] } };
      return (own?.sentTo ?? []).join('\n') === mine;
    });
}
