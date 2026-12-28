import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import { isReserved } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import type { Reader } from '../engine/rows.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import { type Case, handleOf, mailboxesOf, sameJson } from './case.ts';
import { type Field, type Outgoing, folded, isAddress, orders } from './ordered-words.ts';
import { nameOfBot, serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import { isFromOwner } from './steps.ts';
import type { OrderRead } from './types.ts';

// Whether the owner has ordered, in this run and in their own words, that exactly this goes to exactly these: then a
// permission that does not cover private information asks nothing more (R-023, R-547). A model says which words those are
// (`order-reader.ts`), and that alone counts for nothing. The code here holds each of them against the message and the act:
//
// - the message is the newest of the owner, typed or spoken, with nothing pasted or attached, and they have refused nothing
//   since;
// - whoever gets it is quoted whole, and all that goes out is quoted whole, each for the argument that the words name;
// - the act adds or sends, by its words and by the name of the tool;
// - no word of the message is left over that could make it later, never, perhaps, or somebody else's (`ordered-words.ts`);
// - nothing has gone out by this order yet. One that names several things covers each of them once.
//
// Whatever fails one of these is one question.

/** A message of the owner in this run. */
export interface OwnersWords {
  id: string;
  text: string;
  /** When it was said, which "tomorrow" goes by. */
  at: number;
}

/** Whether there is anything to ask a model about: what goes out stands in the owner's newest message, and so does who gets it. */
export function mayBeOrdered(c: Case): { said: OwnersWords[]; out: Outgoing } | null {
  const said = saidByOwner(c);
  const newest = said?.at(-1);
  const out = newest === undefined ? null : outgoingOf(c);
  if (said === null || newest === undefined || out === null) return null;
  // Rows of spaces and lines are something that the owner has not said, unless they wrote them so.
  if (out.values.some((v) => /[^\S ]|\s{2}|^\s|\s$/.test(v) && !newest.text.includes(v))) return null;
  const text = folded(newest.text);
  return [...out.receivers, ...out.values].every((x) => text.includes(folded(x))) ? { said, out } : null;
}

/** The order that this act is, held against the message at this moment. Null: it is none, or it was used. */
export function orderOf(c: Case): OrderRead | null {
  const { order } = c.a;
  if (order?.time !== 'now') return null;
  const found = mayBeOrdered(c);
  const newest = found?.said.at(-1);
  if (found === null || newest === undefined || newest.id !== order.message) return null;
  const { said, out } = found;
  // Anything earlier in the run that keeps something back still holds.
  if (said.slice(0, -1).some(({ text }) => isReserved(text) || holdsBack(text, out.receivers))) return null;
  const read = orders(newest.text, order, out, calledIn(c));
  if (read === null || isUsed(c, newest, read.part)) return null;
  const { message, act, receivers, content, time } = order;
  return { message, act, receivers, content, time, ...read };
}

/** What the owner calls the bot. */
export const calledIn = (c: Case): string[] => [c.run.bot, nameOfBot(c.t, c.run.bot) ?? c.run.bot];
/** Null: nobody is there who could have ordered it just now. */
export const saidByOwner = (c: Case): OwnersWords[] | null =>
  !c.run.attended || c.isLeftBehind || c.run.mandate !== undefined || !isFromOwner(c.t, c.run)
    ? null
    : saidInRun(c);

/**
 * Every run of the works that have read the owner's message, and the ones that began in them. What came first in them is asked
 * of no clock, which can be put back, and a message, a card and an act share no number. So the message carries the ids of all
 * that had happened when it came, and whatever else is found has happened since. Without that note all of it counts: at worst
 * that is one question more.
 */
const OF_WORK = 'run_id IN (SELECT id FROM runs WHERE root_id IN (SELECT value FROM json_each(?1)))';
const SINCE = 'id NOT IN (SELECT value FROM json_each(?2))';
/** For these two: the works, and what had happened in them before the message. */
function sinceOf(r: Reader, message: string, root: string): [works: string, done: string] {
  const row = r.prepare('SELECT work_note FROM messages WHERE id = ?').get([message]);
  const note = JSON.parse(String(row?.['work_note'] ?? '{}')) as { done?: string[]; earlier?: string[] };
  return [JSON.stringify([root, ...(note.earlier ?? [])]), JSON.stringify(note.done ?? [])];
}

/**
 * Whether something has gone out by this message, in whichever work, or the same kind of act since it came by another yes of
 * theirs. A different part is still available only under the same division into things. Otherwise "Red and Blue"
 * and "Blue and Green" could each pass as unused. The order in which a model lists the quotations does not matter.
 */
export function isUsed(c: Case, { id }: OwnersWords, part?: string): boolean {
  const list = c.a.order?.content.toSorted();
  return c.t
    .prepare(
      `SELECT facts ->> '$.order.message' AS message, facts ->> '$.order.part' AS part,
              facts -> '$.order.content' AS content FROM actions
       WHERE id <> ?3 AND state IN ('dispatched', 'confirmed', 'unconfirmed')
         AND ((instr(facts, ?4) > 0 AND facts ->> '$.order.message' = ?4)
           OR (tool = ?5 AND operation = ?6 AND ${SINCE} AND ${OF_WORK}))`,
    )
    .all([...sinceOf(c.t, id, c.run.rootId), c.a.actionId ?? '', id, c.a.tool, c.a.operation])
    .some((a) => {
      if (part === undefined || a['message'] !== id || a['part'] === null || a['part'] === part) return true;
      const earlier: unknown = JSON.parse(String(a['content']));
      return !Array.isArray(earlier) || !sameJson(earlier.toSorted(), list);
    });
}

/**
 * The owner's messages of this run, oldest first. Null where the newest word of theirs in the talk is not one of these, or
 * not theirs beyond doubt, or came with something that another hand made.
 */
function saidInRun(c: Case): OwnersWords[] | null {
  const runs = [c.run.id, c.run.rootId] as const;
  const rows = c.t
    .prepare(
      `SELECT m.id, m.n, m.run_id, m.blocks, m.created_at,
         m.source = 'owner' AND ifnull(d.kind, '') IN ('phone', 'mac') AND ifnull(d.is_owners, 0) = 1 AS is_theirs
       FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND (m.run_id IN (?1, ?2) OR (m.thread_id = (SELECT thread_id FROM runs WHERE id = ?2)
         AND m.n > (SELECT max(n) FROM messages WHERE run_id IN (?1, ?2) AND role = 'owner'))) ORDER BY m.n`,
    )
    .all([...runs]);
  const last = rows.at(-1);
  if (last?.['is_theirs'] !== 1 || !runs.includes(String(last['run_id']))) return null;
  if (hasAnswered(c.t, String(last['id']), c.run.rootId)) return null;
  const said = rows.flatMap((m) => {
    const parts = saidIn(messageParts(JSON.parse(String(m['blocks'])) as MessageBlock[]));
    return [{ id: String(m['id']), at: Number(m['created_at']), parts }];
  });
  if (said.at(-1)?.parts.some(({ by }) => by !== 'owner') !== false) return null;
  return said.map(({ id, at, parts }) => ({
    ...{ id, at },
    text: parts.flatMap(({ by, text }) => (by === 'owner' ? [text] : [])).join('\n'),
  }));
}
/**
 * What the owner has answered on a card since their message is a word of theirs too, and it may take the order back. A refusal
 * of any act does: the same thing, tried again, is not ordered any more until they say it anew.
 */
const hasAnswered = (r: Reader, message: string, root: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM cards
         WHERE ${OF_WORK} AND ${SINCE} AND kind IN ('question', 'draft') AND resolved_by IS NOT NULL
       UNION ALL SELECT 1 FROM approvals
         WHERE decision IN ('deny', 'never') AND ${SINCE} AND action_id IN (SELECT id FROM actions WHERE ${OF_WORK})
       LIMIT 1`,
    )
    .get(sinceOf(r, message, root)) !== undefined;

// -- What the act takes out

/**
 * Null: code cannot list it whole, as with a file, a group, or an act of another form. What is typed into a page is one of
 * these, as nobody can tell from the words which page and which field were meant.
 */
function outgoingOf(c: Case): Outgoing | null {
  const { audience, payload, tool } = c.a;
  if (audience?.group === true || audience?.public === true) return null;
  const people = [...c.recipients, ...(audience?.recipients ?? [])].map(({ handle }) => handleOf(handle));
  if (mcpServer(tool) !== null) return ofServer(c, people);
  const text = textIn(payload);
  if (c.send === null || c.send.attachments.length > 0 || text === null || people.length === 0) return null;
  const subject = c.send.channel === 'mail' ? c.send.subject : '';
  return outgoing(
    people,
    [
      { names: [], values: [text], isMain: true },
      { names: ['subject', 'betreff', 'objet', 'asunto'], values: [subject], isMain: false },
    ].filter(({ values }) => values.some((v) => v !== '')),
    {
      known: [],
      isSent: true,
      says: [],
      ...(c.send.channel === 'mail' ? { mailboxes: mailboxesOf(c.send) } : {}),
    },
  );
}

const wordSet = (all: string): ReadonlySet<string> => new Set(all.trim().split(/\s+/));
// The name of a tool says what it does. It adds or sends, by one of these words, and each other word of it is a plain entry,
// the name of the service, or something that the owner has said. Some things are never ordered by "add" or "create".
const ADDS = wordSet('create add new insert append write make log put save comment note record enter');
const SENDS = wordSet('send post submit reply');
/** What is added is a message then, however the tool calls it. */
const MESSAGES = wordSet('message messages mail email dm sms chat');
const DOES_MORE = wordSet(`
  delete remove update edit move archive close cancel set replace merge rename clear reset purge undo change modify upsert sync
  transfer pay buy book invite run execute deploy assign grant revoke read get find search publish push share import approve
`);
const ENTRIES = wordSet(`
  task tasks todo todos note notes ticket tickets issue issues card cards row rows item items entry entries comment comments
  record records reminder reminders line lines page pages
`);
const PLAIN = wordSet('a an the to in into on for with of by and list text api chat v1 v2 v3');
const NEVER = wordSet(`
  money payment payments payout payouts invoice invoices order orders purchase purchases refund refunds charge charges
  subscription subscriptions donation donations transaction transactions trade trades wallet bank
  member members user users admin admins owner owners team teams role roles permission permissions access invitation invitations
  guest guests collaborator collaborators people group groups account accounts
  link links public shared webhook webhooks key keys token tokens secret secrets password passwords credential credentials domain
  hook hooks rule rules
`);
/** What the tool does beyond adding a plain entry. Null: nobody orders that by the words of a message. */
function doesOf(tool: string, label: string): Pick<Outgoing, 'isSent' | 'says' | 'createsPost'> | null {
  const [, server = '', ...name] = tool.split(':');
  const all = wordsOf(name.join(' '));
  if (all[0] === 'list' || all.some((w) => DOES_MORE.has(w) || NEVER.has(w))) return null;
  if (!all.some((w) => ADDS.has(w) || SENDS.has(w))) return null;
  const isEntry = all.some((w) => ENTRIES.has(w));
  const isSent = all.includes('send') || all.some((w) => MESSAGES.has(w) || (SENDS.has(w) && !isEntry));
  const service = [...wordsOf(label), ...wordsOf(server)];
  const says = all.filter(
    (w) => ![ADDS, SENDS, MESSAGES, ENTRIES, PLAIN].some((known) => known.has(w)) && !service.includes(w),
  );
  return { isSent, says, createsPost: all.join(' ') === 'create post' };
}
/** Arguments for the thing itself, and those for whoever gets it. */
const MAIN = wordSet(
  'title name text note content body message summary description task todo item comment subject query q',
);
const RECEIVES = wordSet(
  'to recipient recipients email emails address channel conversation chat receiver user contact cc bcc',
);
/** "dueDate" and "due_date" are "due date". */
const wordsOf = (name: string): string[] =>
  name
    .replaceAll(/(\p{Ll}|\p{N})(?=\p{Lu})/gu, '$1 ')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '');

/** The arguments of a tool of a server: each at the top, one that its schema names, with a text, a number or a list of these. */
function ofServer(c: Case, people: readonly string[]): Outgoing | null {
  const label = serverToolsRule()?.wordsOf(c.t, c.a.tool)?.label;
  const schema = serverToolsRule()?.schemaOf(c.t, c.a.tool);
  const args = argsIn(textIn(c.a.payload));
  if (label === undefined || !isObject(schema) || args === null || isShared(c, label)) return null;
  const does = doesOf(c.a.tool, label);
  if (does === null) return null;
  const { properties, required } = schema;
  if (!isObject(properties)) return null;
  const receivers = [label, ...people];
  const fields: Field[] = [];
  const mailboxes: NonNullable<Outgoing['mailboxes']> = [];
  for (const [name, v] of Object.entries(args)) {
    const its = Object.hasOwn(properties, name) ? properties[name] : undefined;
    // One that the server does not name, or that is empty, says something that nobody can quote.
    if (its === undefined || !/^[A-Za-z_][\w.-]{0,63}$/.test(name)) return null;
    const called = wordsOf(name);
    const role = called.at(-1);
    const receives = RECEIVES.has(role ?? '');
    const values = textsOf(v);
    // A server can call a destination anything. Only fixed metadata may go unmentioned.
    if (isMetadata(name, v) && saysNothing(its, v)) continue;
    if (values === null || values.length === 0 || values.some((x) => x.trim() === '')) return null;
    if (new Set(values.map(folded)).size < values.length) return null;
    // An opaque id cannot be compared as prose or resolved as an address.
    if ((receives || role === 'id' || role === 'ids') && !values.every(isAddress)) return null;
    if (!values.some(isAddress)) {
      const isOnlyOne = Array.isArray(required) && required.length === 1 && required[0] === name;
      const isMain = isOnlyOne || MAIN.has((called.at(-1) ?? '').replace(/(?<=..)s$/, ''));
      fields.push({ names: [called.join(' ')], values, isMain });
    } else if (receivers.length > 1 + people.length || !values.every(isAddress) || !receives)
      // Who is written to and who is written about stand in two fields, and code cannot tell one from the other.
      return null;
    else {
      if (role === 'cc' || role === 'bcc' || role === 'to')
        for (const handle of values) mailboxes.push({ role, handle });
      receivers.push(...values);
    }
  }
  const known = Object.keys(properties).map((name) => wordsOf(name).join(' '));
  return outgoing(receivers, fields, {
    ...does,
    known,
    ...(mailboxes.length === 0 ? {} : { mailboxes }),
  });
}
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMetadata = (name: string, v: Json): boolean =>
  (name === 'version' && typeof v === 'number') ||
  (name === 'kind' && typeof v === 'string' && ENTRIES.has(v)) ||
  (name === 'notify' && v === false);
/** It is what the server takes without it, or all that it takes. */
function saysNothing(schema: Json | undefined, v: Json): boolean {
  if (!isObject(schema)) return false;
  const { default: standard, const: only, enum: choices } = schema;
  const one = Array.isArray(choices) && choices.length === 1 ? choices[0] : undefined;
  return [standard, only, one].some((x) => x !== undefined && sameJson([x], [v]));
}
function textIn(payload: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(payload);
  } catch {
    return null;
  }
}
function argsIn(text: string | null): Record<string, Json> | null {
  try {
    const v = JSON.parse(text ?? '') as Json;
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}
/** Null for anything that has fields of its own, and for a yes or no, which nobody quotes. */
function textsOf(v: Json): string[] | null {
  if (typeof v === 'string' || typeof v === 'number') return [String(v)];
  if (!Array.isArray(v)) return null;
  const all = v.map((x) => (Array.isArray(x) ? null : textsOf(x)));
  return all.includes(null) ? null : all.flatMap((x) => x ?? []);
}
/** The owner calls two servers the same, so the name says not which. */
const isShared = (c: Case, label: string): boolean =>
  c.t
    .prepare("SELECT label FROM accounts WHERE kind = 'mcp' AND id <> ?")
    .all([c.account?.id ?? ''])
    .some((a) => folded(String(a['label'])) === folded(label));

const outgoing = (
  receivers: readonly string[],
  fields: readonly Field[],
  does: Pick<Outgoing, 'known' | 'isSent' | 'says' | 'createsPost' | 'mailboxes'>,
): Outgoing | null => {
  const values = [...new Set(fields.flatMap((f) => f.values))];
  if (values.length === 0) return null;
  return { receivers: [...new Set(receivers)], values, fields: [...fields], ...does };
};
