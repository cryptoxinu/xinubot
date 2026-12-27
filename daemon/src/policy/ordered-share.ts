import type { Json, MessageBlock } from '@xinu/proto';
import { isReserved, isUnsaid } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { sentencesOf } from '../bots/delegation/sent-on.ts';
import type { Reader } from '../engine/rows.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import { type Case, handleOf } from './case.ts';
import { serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import { isFromOwner } from './steps.ts';
import type { OrderRead } from './types.ts';

// Whether the owner has ordered, in this run and in their own words, that exactly this goes to exactly these: then a
// permission that does not cover private information asks nothing more (R-023, R-547). A model says which words those are
// (`order-reader.ts`), and that alone counts for nothing. The code here holds each of them against the message and the act:
//
// - the message is the newest of the owner, typed or spoken, with nothing pasted or attached;
// - whoever gets it is quoted whole, and all that goes out is quoted whole;
// - no word of the message is left over that could make it later, never, perhaps, or somebody else's.
//
// Whatever fails one of these is one question.

/** A message of the owner in this run. */
export interface OwnersWords {
  id: string;
  text: string;
}
/** What an act takes out, and to whom. */
export interface Outgoing {
  /** Each by the one name that is compared. */
  receivers: string[];
  values: string[];
}

/** Whether there is anything to ask a model about: what goes out stands in the owner's newest message, and so does who gets it. */
export function mayBeOrdered(c: Case): { said: OwnersWords[]; out: Outgoing } | null {
  if (!c.run.attended || c.isLeftBehind || c.run.mandate !== undefined || !isFromOwner(c.t, c.run))
    return null;
  const said = saidInRun(c);
  const newest = said?.at(-1);
  const out = newest === undefined ? null : outgoingOf(c);
  if (said === null || newest === undefined || out === null) return null;
  const text = folded(newest.text);
  return [...out.receivers, ...out.values].every((x) => text.includes(folded(x))) ? { said, out } : null;
}

export function isOrdered(c: Case): boolean {
  const { order } = c.a;
  if (order?.time !== 'now') return false;
  const found = mayBeOrdered(c);
  const newest = found?.said.at(-1);
  if (found === null || newest?.id !== order.message) return false;
  const { said, out } = found;
  // Anything earlier in the run that keeps something back, or the last word to the owner, still holds.
  if (said.some(({ text }) => isReserved(text) || holdsBack(text, out.receivers))) return false;
  if (sentencesOf(newest.text).some(isUnsaid)) return false;
  return coversAll(order, out) && accountsFor(newest.text, order);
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
  if (hasAnswered(c.t, runs, Number(last['created_at']))) return null;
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
/** What the owner has answered on a card since is a word of theirs too, and it may take the order back. */
const hasAnswered = (r: Reader, runs: readonly [string, string], since: number): boolean =>
  r
    .prepare(
      `SELECT 1 FROM cards WHERE run_id IN (?, ?) AND kind = 'question' AND resolved_by IS NOT NULL AND resolved_at >= ?`,
    )
    .get([...runs, since]) !== undefined;

// -- What the act takes out

/** Null: code cannot list it whole, as with a file, a group, or an act of another form. */
function outgoingOf(c: Case): Outgoing | null {
  const { audience, payload, typed, tool } = c.a;
  if (audience?.group === true || audience?.public === true) return null;
  const people = [...c.recipients, ...(audience?.recipients ?? [])].map(({ handle }) => handleOf(handle));
  const server = mcpServer(tool);
  if (server !== null) return ofServer(c, people);
  const text = textIn(payload);
  if (c.send !== null) {
    if (c.send.attachments.length > 0 || text === null || people.length === 0) return null;
    const subject = c.send.channel === 'mail' ? c.send.subject : '';
    return outgoing(people, [text, subject]);
  }
  if (typed === undefined || people.length > 0) return null;
  const site = URL.parse(typed.origin);
  if (site?.protocol !== 'https:' || site.port !== '') return null;
  return outgoing([site.hostname.replace(/^www\./, '')], [typed.text]);
}

/** The arguments of a tool of a server: each at the top, with a text, a number or a list of these. */
function ofServer(c: Case, people: readonly string[]): Outgoing | null {
  const label = serverToolsRule()?.wordsOf(c.t, c.a.tool)?.label;
  const args = argsIn(textIn(c.a.payload));
  if (label === undefined || args === null || isShared(c, label)) return null;
  const all = Object.entries(args).map(([name, v]) => ({ name, values: textsOf(v) }));
  if (all.some(({ name, values }) => values === null || !/^[A-Za-z_][\w.-]{0,63}$/.test(name))) return null;
  // Who is written to and who is written about stand in two fields, and code cannot tell one from the other.
  const naming = all.filter(({ values }) => values?.some(isAddress));
  if (naming.length > 1) return null;
  const values = all.flatMap(({ values }) => values ?? []);
  return outgoing(
    [label, ...people, ...values.filter(isAddress)],
    values.filter((v) => !isAddress(v)),
  );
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
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
/** Null for anything that has fields of its own, and for a yes or no, which nobody quotes. */
function textsOf(v: Json): string[] | null {
  if (v === null) return [];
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

/** A person, or a channel. */
const isAddress = (v: string): boolean => /^\s*[#@]|\S@\S/.test(v);
const outgoing = (receivers: readonly string[], values: readonly string[]): Outgoing | null => {
  const said = values.filter((v) => v.trim() !== '');
  return said.length === 0 ? null : { receivers: [...new Set(receivers)], values: [...new Set(said)] };
};

// -- The quotations against it

/** A text as two are compared: letters, words and marks as they are, without the space and the full stop around them. */
const folded = (text: string): string =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/^ | ?[.,;!]? ?$/g, '');
const isSamePlace = (a: string, b: string): boolean =>
  isAddress(a) || isAddress(b) ? handleOf(folded(a)) === handleOf(folded(b)) : folded(a) === folded(b);

/** Everything that goes out is quoted, everybody who gets it is quoted, and nothing is quoted beside these. */
function coversAll({ receivers, content }: OrderRead, out: Outgoing): boolean {
  const fits = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean =>
    a.every((x) => b.some((y) => same(x, y))) && b.every((y) => a.some((x) => same(x, y)));
  // An address among the content could be that of whoever should have got it.
  if (content.some(isAddress)) return false;
  return (
    fits(receivers, out.receivers, isSamePlace) &&
    fits(content, out.values, (a, b) => folded(a) === folded(b))
  );
}

const words = (all: string): ReadonlySet<string> => new Set(all.trim().split(/\s+/));
/**
 * All that may be left of a message beside the quotations. None of these allows anything: they are what says nothing for or
 * against, and every word that is not here is a question to the owner.
 */
const EMPTY = words(`
  please kindly hey hi hello ok okay thanks thank you now also and that a an the my to in into on onto at with cc bcc
  bitte danke mal jetzt auch und dass ein eine einen der die das den dem im in ins an ans auf zu zum zur mein meine rein hinzu
  merci et à au aux dans le la les sur un une por favor gracias y en el los las al
`);
/** So a wish begins that has the form of a question. "Did you" and "Hast du" are none. */
const WISHES = [
  ...['can you', 'could you', 'would you', 'will you', 'i want you to', 'i need you to', "i'd like you to"],
  ...['kannst du', 'könntest du', 'würdest du', 'können sie', 'könnten sie', 'würden sie'],
];
/** What a quoted act cannot be, as it would say that nothing is done, or not now, or that it was. */
const NO_ACT = words(`
  not never no nothing nobody without if when unless until once maybe perhaps only later soon tomorrow tonight today
  monday tuesday wednesday thursday friday saturday sunday did do does have has had was were is are fwd fw re example
  nicht nie niemals kein keine nichts ohne falls wenn sobald bis vielleicht nur später bald morgen heute übermorgen
  montag dienstag mittwoch donnerstag freitag samstag sonntag hast hat haben habt ist war sind wurde beispiel
  pas jamais si quand demain non nunca no mañana cuando
`);

interface Span {
  from: number;
  to: number;
}
const LETTER = /[\p{L}\p{N}\p{M}_]/u;
const MARKS = /["“”„«»]/u;

/** Whether the message is these quotations and nothing more that matters. */
function accountsFor(message: string, { act, receivers, content }: OrderRead): boolean {
  const text = message.normalize('NFC');
  if (!/^\p{L}+(?:-\p{L}+)?$/u.test(act) || NO_ACT.has(act.toLowerCase())) return false;
  const spans: Span[] = [];
  // The longest first, so that a word of one is not taken for another.
  const quotes = [...new Set([...receivers, ...content, act].map((q) => q.normalize('NFC').trim()))];
  for (const quote of quotes.toSorted((a, b) => b.length - a.length)) {
    const at = placeOf(text, quote, spans);
    if (at === null) return false;
    // `"Buy paint"` is what the owner calls it. Marks around anything else make it the words of somebody else.
    const isTitle = content.some((x) => x.normalize('NFC').trim() === quote);
    spans.push(isTitle ? withMarks(text, at) : at);
  }
  spans.sort((a, b) => a.from - b.from);
  const gaps = [...spans, { from: text.length, to: text.length }].map((s, i) =>
    text
      .slice(spans[i - 1]?.to ?? 0, s.from)
      .toLowerCase()
      .replaceAll('’', "'"),
  );
  const [first = '', ...rest] = gaps;
  const wish = WISHES.find((w) => new RegExp(`(?<!\\p{L})${w}(?!\\p{L})`, 'u').test(first));
  const left = [wish === undefined ? first : first.replace(wish, ' '), ...rest].join('\n');
  // "Send Red to Tickets …" trails off, and a question that is no wish orders nothing.
  if (gaps.some((g) => /\.\s*\./.test(g)) || (left.includes('?') && wish === undefined)) return false;
  return (
    /^[\p{L}\p{N}\p{M}\s.,:;!?–—-]*$/u.test(left) &&
    (left.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).every((w) => EMPTY.has(w))
  );
}

/** Where it stands as a whole: "Tickets" is not in "Tickets-West", and no address is in a longer one. */
function placeOf(text: string, quote: string, taken: readonly Span[]): Span | null {
  if (quote === '') return null;
  for (let from = text.indexOf(quote); from >= 0; from = text.indexOf(quote, from + 1)) {
    const to = from + quote.length;
    const isWhole = !joins(text.slice(0, from), 'before') && !joins(text.slice(to), 'behind');
    if (isWhole && taken.every((s) => to <= s.from || from >= s.to)) return { from, to };
  }
  return null;
}
/** Whether what stands there belongs to the same word, name or address. */
function joins(side: string, where: 'before' | 'behind'): boolean {
  const near = where === 'before' ? [...side.slice(-8)].reverse() : [...side.slice(0, 8)];
  for (const x of near) {
    if (/\s/u.test(x) || MARKS.test(x)) return false;
    if (LETTER.test(x) || !/[.,:;!?]/u.test(x)) return true;
  }
  return false;
}
const withMarks = (text: string, { from, to }: Span): Span =>
  MARKS.test(text[from - 1] ?? '') && MARKS.test(text[to] ?? '')
    ? { from: from - 1, to: to + 1 }
    : { from, to };
