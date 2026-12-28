import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import { isReserved } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import type { Reader } from '../engine/rows.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import { type Case, handleOf, sameJson } from './case.ts';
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
}

/** Whether there is anything to ask a model about: what goes out stands in the owner's newest message, and so does who gets it. */
export function mayBeOrdered(c: Case): { said: OwnersWords[]; out: Outgoing } | null {
  if (!c.run.attended || c.isLeftBehind || c.run.mandate !== undefined || !isFromOwner(c.t, c.run))
    return null;
  const said = saidInRun(c);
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
  const called = [c.run.bot, nameOfBot(c.t, c.run.bot) ?? c.run.bot];
  const read = orders(newest.text, order, out, called);
  if (read === null || isUsed(c, newest, read.part)) return null;
  const { message, act, receivers, content, time } = order;
  return { message, act, receivers, content, time, ...read };
}

/**
 * Every run of the work that the owner's message began. What came first in it is asked of no clock, which can be put back, and
 * a message, a card and an act share no number. So whatever happened anywhere in the work counts, also from before a newer
 * message of theirs: at worst that is one question more.
 */
const OF_WORK = 'run_id IN (SELECT id FROM runs WHERE root_id = ?)';

/**
 * Whether something has gone out by this message, or the same kind of act in this work by another yes of theirs. Of an order
 * with several things only the same one is used, where both say which they were.
 */
function isUsed(c: Case, { id }: OwnersWords, part: string | undefined): boolean {
  return c.t
    .prepare(
      `SELECT facts ->> '$.order.message' AS message, facts ->> '$.order.part' AS part FROM actions
       WHERE ${OF_WORK} AND id <> ? AND state IN ('dispatched', 'confirmed', 'unconfirmed')
         AND (facts ->> '$.order.message' = ? OR (tool = ? AND operation = ?))`,
    )
    .all([c.run.rootId, c.a.actionId ?? '', id, c.a.tool, c.a.operation])
    .some((a) => part === undefined || a['message'] !== id || a['part'] === null || a['part'] === part);
}

/**
 * The owner's messages of this run, oldest first. Null where the newest word of theirs in the talk is not one of these, or
 * not theirs beyond doubt, or came with something that another hand made.
 */
function saidInRun(c: Case): OwnersWords[] | null {
  const runs = [c.run.id, c.run.rootId] as const;
  const rows = c.t
    .prepare(
      `SELECT m.id, m.n, m.run_id, m.blocks,
         m.source = 'owner' AND ifnull(d.kind, '') IN ('phone', 'mac') AND ifnull(d.is_owners, 0) = 1 AS is_theirs
       FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND (m.run_id IN (?1, ?2) OR (m.thread_id = (SELECT thread_id FROM runs WHERE id = ?2)
         AND m.n > (SELECT max(n) FROM messages WHERE run_id IN (?1, ?2) AND role = 'owner'))) ORDER BY m.n`,
    )
    .all([...runs]);
  const last = rows.at(-1);
  if (last?.['is_theirs'] !== 1 || !runs.includes(String(last['run_id']))) return null;
  if (hasAnswered(c.t, c.run.rootId)) return null;
  const said = rows.flatMap((m) => {
    const parts = saidIn(messageParts(JSON.parse(String(m['blocks'])) as MessageBlock[]));
    return [{ id: String(m['id']), parts }];
  });
  if (said.at(-1)?.parts.some(({ by }) => by !== 'owner') !== false) return null;
  return said.map(({ id, parts }) => ({
    id,
    text: parts.flatMap(({ by, text }) => (by === 'owner' ? [text] : [])).join('\n'),
  }));
}
/**
 * What the owner has answered on a card of this work is a word of theirs too, and it may take the order back. A refusal of any
 * act in it does: the same thing, tried again, is not ordered any more.
 */
const hasAnswered = (r: Reader, root: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM cards WHERE ${OF_WORK} AND kind IN ('question', 'draft') AND resolved_by IS NOT NULL
       UNION ALL SELECT 1 FROM approvals WHERE decision IN ('deny', 'never')
         AND action_id IN (SELECT id FROM actions WHERE ${OF_WORK}) LIMIT 1`,
    )
    .get([root, root]) !== undefined;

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
  );
}

const wordSet = (all: string): ReadonlySet<string> => new Set(all.trim().split(/\s+/));
/** What the name of a tool that adds or sends has in it, and what it has when it does something else too. */
const ADDS = wordSet(
  'create add new insert post send append write make submit publish log put push save comment note record enter',
);
const DOES_MORE = wordSet(`
  delete remove update edit move archive close cancel set replace merge rename clear reset purge undo change modify upsert sync
  transfer pay buy book invite run execute deploy assign grant revoke read get list find search
`);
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
  const does = wordsOf(c.a.tool.split(':').slice(2).join(' '));
  if (!does.some((w) => ADDS.has(w)) || does.some((w) => DOES_MORE.has(w))) return null;
  const label = serverToolsRule()?.wordsOf(c.t, c.a.tool)?.label;
  const schema = serverToolsRule()?.schemaOf(c.t, c.a.tool);
  const args = argsIn(textIn(c.a.payload));
  if (label === undefined || !isObject(schema) || args === null || isShared(c, label)) return null;
  const { properties, required } = schema;
  if (!isObject(properties)) return null;
  const receivers = [label, ...people];
  const fields: Field[] = [];
  for (const [name, v] of Object.entries(args)) {
    const its = Object.hasOwn(properties, name) ? properties[name] : undefined;
    // One that the server does not name, or that is empty, says something that nobody can quote.
    if (its === undefined || !/^[A-Za-z_][\w.-]{0,63}$/.test(name)) return null;
    if (saysNothing(its, v)) continue;
    const values = textsOf(v);
    if (values === null || values.length === 0 || values.some((x) => x.trim() === '')) return null;
    if (new Set(values.map(folded)).size < values.length) return null;
    const called = wordsOf(name);
    if (!values.some(isAddress)) {
      const isOnlyOne = Array.isArray(required) && required.length === 1 && required[0] === name;
      const isMain = isOnlyOne || MAIN.has((called.at(-1) ?? '').replace(/(?<=..)s$/, ''));
      fields.push({ names: [called.join(' ')], values, isMain });
    } else if (
      receivers.length > 1 + people.length ||
      !values.every(isAddress) ||
      !RECEIVES.has(called.at(-1) ?? '')
    )
      // Who is written to and who is written about stand in two fields, and code cannot tell one from the other.
      return null;
    else receivers.push(...values);
  }
  return outgoing(
    receivers,
    fields,
    Object.keys(properties).map((name) => wordsOf(name).join(' ')),
  );
}
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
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
  known: readonly string[] = [],
): Outgoing | null => {
  const values = [...new Set(fields.flatMap((f) => f.values))];
  if (values.length === 0) return null;
  return { receivers: [...new Set(receivers)], values, fields: [...fields], known: [...known] };
};
