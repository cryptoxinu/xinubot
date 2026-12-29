import type { Json, JsonObject } from '@xinu/proto';
import type { StoredResult } from '../tools/stored.ts';

// One result can hold many mails or pages. What one of them says is no proof for another.

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** How the tools name the block in which the text of one thing stands, counted with the facts as the first. */
const BLOCKS = ['textBlock', 'quotedBlock', 'block'];
/** What names a thing or counts blocks, and so says no number of it. */
const NAMES = new Set([...BLOCKS, 'ref', 'messageId', 'threadId', 'leftOut']);

/** A block that a tool closed with a mark, which no text in it can know. */
const CLOSED = /^\[([^\n]{1,400}) ([a-f0-9]{12}): untrusted text of [^\n]*\]\n([\s\S]*?)\n?\[end \2\]$/gmu;
interface Block {
  /** Such as `text of mail_1`. Empty for one that no tool closed. */
  head: string;
  text: string;
}
const closedIn = (text: string): Block[] =>
  [...text.matchAll(CLOSED)].map(([, head = '', , body = '']) => ({ head, text: body }));
const blockOf = (text: string): Block => {
  const [one, ...more] = closedIn(text);
  return one === undefined || more.length > 0 ? { head: '', text } : one;
};

function parsed(text: string): Json | undefined {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
}

/** The things in the facts that hold this reference: of a list the one entry, else all of it. */
function thingsWith(facts: Json, holds: (leaf: string) => boolean): JsonObject[] {
  const found = new Set<JsonObject>();
  const look = (v: Json, thing: JsonObject | null): void => {
    if (Array.isArray(v)) for (const x of v) look(x, isObject(x) ? x : thing);
    else if (isObject(v)) for (const x of Object.values(v)) look(x, thing);
    else if (typeof v === 'string' && thing !== null && holds(v)) found.add(thing);
  };
  look(facts, isObject(facts) ? facts : null);
  return [...found];
}
/** Each value on a line of its own, with its name in front as a label. */
function linesOf(v: Json, name = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => linesOf(x, name));
  if (isObject(v)) return Object.entries(v).flatMap(([k, x]) => (NAMES.has(k) ? [] : linesOf(x, k)));
  return v === null || typeof v === 'boolean' ? [] : [name === '' ? String(v) : `${name}: ${String(v)}`];
}
const blockNumbers = (thing: JsonObject): number[] =>
  BLOCKS.flatMap((k) => (typeof thing[k] === 'number' ? [thing[k]] : []));
function allBlockNumbers(v: Json): number[] {
  if (Array.isArray(v)) return v.flatMap(allBlockNumbers);
  return isObject(v) ? [...blockNumbers(v), ...Object.values(v).flatMap(allBlockNumbers)] : [];
}

/**
 * What a result says of the one mail, page or event that a reference names. `full`: the whole of a result that was
 * shortened, with its facts on the first line. Where nothing tells the things apart it is all of the result.
 */
export function partOf(result: Pick<StoredResult, 'content'>, full: string | null, ref: string): string {
  const texts = result.content.map((b) => (b.type === 'text' ? b.text : ''));
  const all = full ?? texts.join('\n');
  const end = all.indexOf('\n');
  const [first, rest]: [string, Block[]] =
    full === null
      ? [texts[0] ?? '', texts.slice(1).map(blockOf)]
      : [end < 0 ? full : full.slice(0, end), end < 0 ? [] : blocksOf(full.slice(end + 1))];
  const isNamed = (b: Block): boolean => b.head.split(' ').includes(ref);
  const facts = parsed(first);
  if (facts === undefined || typeof facts !== 'object') {
    const named = closedIn(all).filter(isNamed);
    return named.length === 0 ? all : named.map((b) => b.text).join('\n');
  }
  const exact = thingsWith(facts, (leaf) => leaf === ref);
  const things = exact.length > 0 ? exact : thingsWith(facts, (leaf) => leaf.includes(ref));
  if (things.length === 0) {
    const holding = rest.filter((b) => isNamed(b) || b.text.includes(ref));
    return holding.length === 0 ? all : holding.map((b) => b.text).join('\n');
  }
  const own = new Set(things.flatMap((x) => (x === facts ? allBlockNumbers(x) : blockNumbers(x))));
  const taken = new Set(allBlockNumbers(facts));
  // A block that no entry claims may be of any of them, unless its own head names one.
  const blocks = rest.filter((b, i) => own.has(i + 1) || isNamed(b) || (!taken.has(i + 1) && b.head === ''));
  const unclaimed = things.includes(facts as JsonObject) ? rest.filter((_, i) => !taken.has(i + 1)) : [];
  return [
    ...things.flatMap((x) => linesOf(x)),
    ...new Set([...blocks, ...unclaimed].map((b) => b.text)),
  ].join('\n');
}
/** The blocks below the facts of a whole result, which stands in one piece. */
function blocksOf(text: string): Block[] {
  const closed = closedIn(text);
  return closed.length === 0 ? [{ head: '', text }] : closed;
}
