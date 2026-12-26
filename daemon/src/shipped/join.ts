import type { JsonObject } from '@xinu/proto';
import { merged } from '../bots/git/lines.ts';
import { type Value, isRecord, same } from '../memory/purge/undo-merge.ts';
import { plainDocument } from '../plain-yaml.ts';

/** One file of a bot three times. Null: it is not there. */
export interface Sides {
  /** As the bot was given it last. */
  given: string | null;
  /** As it stands now, with what the owner and the bot have made of it. */
  now: string | null;
  /** As the starter of this build has it. */
  ships: string | null;
}
/** What becomes of it (R-567). Neither: nothing of ours is new, or it stands there already. */
export interface Joined {
  /** To be written. Null: the file goes. */
  text?: string | null;
  /** Both sides changed the same place, so the owner chooses: this is what stands there if they take the new one. */
  offer?: string;
}

/** What we say of a bot in `BOT.yaml`. Its name, its look and all that gives it something are the owner's. */
const OURS = ['role', 'voice', 'voices', 'attention'];

/** What only we changed comes in, and what the owner or the bot changed stays. */
export function join(path: string, sides: Sides): Joined {
  const { given, now, ships } = sides;
  if (given === ships || now === ships) return {};
  // Taken out by us: it goes only where nobody has made it theirs.
  if (ships === null) return now === given ? { text: null } : {};
  // Taken out by the owner: it stays out. One that is new for them comes, unless something of theirs has its place.
  if (now === null) return given === null ? { text: ships } : {};
  if (given === null) return { offer: ships };
  if (path === 'BOT.yaml') return joinFields(given, now, ships);
  const text = merged(given, now, ships);
  if (text === null) return { offer: ships };
  return text === now ? {} : { text };
}

function joinFields(given: string, now: string, ships: string): Joined {
  const [was, mine, ours] = [fieldsOf(given), fieldsOf(now), fieldsOf(ships)];
  const comes: JsonObject = {};
  const both: JsonObject = {};
  const goes: string[] = [];
  for (const key of OURS) {
    const v = valueOf(was[key], mine[key], ours[key]);
    if (v === BOTH) both[key] = ours[key] ?? null;
    else if (same(v, mine[key])) continue;
    else if (v === undefined) goes.push(key);
    else comes[key] = v;
  }
  const text = withFields(now, comes, goes);
  return {
    ...(text === now ? {} : { text }),
    ...(Object.keys(both).length === 0 ? {} : { offer: withFields(text, both, []) }),
  };
}

const fieldsOf = (text: string): JsonObject => {
  const all: unknown = plainDocument(text).doc.toJS();
  return isRecord(all) ? all : {};
};

const BOTH = Symbol('changed by both');
function valueOf(was: Value, mine: Value, ours: Value): Value | typeof BOTH {
  if (same(was, ours) || same(mine, ours)) return mine;
  if (same(was, mine)) return ours;
  if (!isRecord(mine) || !isRecord(ours)) return BOTH;
  const from = isRecord(was) ? was : {};
  const all: JsonObject = {};
  for (const key of new Set([...Object.keys(mine), ...Object.keys(ours)])) {
    const v = valueOf(from[key], mine[key], ours[key]);
    if (v === BOTH) return BOTH;
    if (v !== undefined) all[key] = v;
  }
  return all;
}

/** The same text, with the remarks of the owner, and these fields as they are given here. */
function withFields(text: string, fields: JsonObject, goes: readonly string[]): string {
  if (Object.keys(fields).length + goes.length === 0) return text;
  const { doc } = plainDocument(text);
  for (const key of goes) doc.delete(key);
  for (const [key, value] of Object.entries(fields))
    if (value === null) doc.delete(key);
    else doc.set(key, doc.createNode(value));
  return doc.toString({ lineWidth: 0 });
}
