import type { JsonObject } from '@xinu/proto';
import { merged, mergedTaking } from '../bots/git/lines.ts';
import { type Value, isRecord, same } from '../memory/purge/undo-merge.ts';
import { jobText } from '../bots/recipe.ts';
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
  /**
   * Both sides changed the same place, so the owner chooses: this is the whole file if they take the new one. It has
   * everything of `text`, and what they changed in other places.
   */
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
  if (path.endsWith('/automation.json')) return joinJob(given, now, ships);
  const text = merged(given, now, ships);
  if (text === null) return { offer: mergedTaking(given, now, ships) };
  return text === now ? {} : { text };
}

function joinFields(given: string, now: string, ships: string): Joined {
  const [was, mine, ours] = [fieldsOf(given), fieldsOf(now), fieldsOf(ships)];
  const stays: Fields = new Map();
  const taken: Fields = new Map();
  for (const key of OURS) {
    const v = both(was[key], mine[key], ours[key]);
    if (!same(v.stays, mine[key])) stays.set(key, v.stays);
    if (!same(v.taken, v.stays)) taken.set(key, v.taken);
  }
  const text = withFields(now, stays);
  return {
    ...(text === now ? {} : { text }),
    ...(taken.size === 0 ? {} : { offer: withFields(text, taken) }),
  };
}

const fieldsOf = (text: string): JsonObject => {
  const all: unknown = plainDocument(text).doc.toJS();
  return isRecord(all) ? all : {};
};

function joinJob(given: string, now: string, ships: string): Joined {
  const [was, mine, ours] = [given, now, ships].map(jobIn);
  // Nobody can say what of a file that cannot be read is whose.
  if (!was || !mine || !ours) return { offer: ships };
  const { stays, taken } = both(was, mine, ours);
  return {
    ...(same(stays, mine) ? {} : { text: jobText(stays ?? null) }),
    ...(same(taken, stays) ? {} : { offer: jobText(taken ?? null) }),
  };
}
function jobIn(text: string): JsonObject | null {
  try {
    const job: unknown = JSON.parse(text);
    return isRecord(job) ? job : null;
  } catch {
    return null;
  }
}

/** One value where what both changed stays theirs, and where it is taken as we have it. Objects go key by key. */
function both(was: Value, mine: Value, ours: Value): { stays: Value; taken: Value } {
  if (same(was, ours) || same(mine, ours)) return { stays: mine, taken: mine };
  if (same(was, mine)) return { stays: ours, taken: ours };
  if (!isRecord(mine) || !isRecord(ours)) return { stays: mine, taken: ours };
  const from = isRecord(was) ? was : {};
  const [stays, taken]: [JsonObject, JsonObject] = [{}, {}];
  for (const key of new Set([...Object.keys(mine), ...Object.keys(ours)])) {
    const v = both(from[key], mine[key], ours[key]);
    if (v.stays !== undefined) stays[key] = v.stays;
    if (v.taken !== undefined) taken[key] = v.taken;
  }
  return { stays, taken };
}

/** Undefined: the field goes. */
type Fields = Map<string, Value>;
/** The same text, with the remarks of the owner, and these fields as they are given here. */
function withFields(text: string, fields: Fields): string {
  if (fields.size === 0) return text;
  const { doc } = plainDocument(text);
  for (const [key, value] of fields)
    if (value === undefined) doc.delete(key);
    else doc.set(key, doc.createNode(value));
  return doc.toString({ lineWidth: 0 });
}
