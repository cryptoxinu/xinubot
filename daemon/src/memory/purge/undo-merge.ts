import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';

export type Value = Json | undefined;
export const isRecord = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const same = (a: Value, b: Value): boolean =>
  a === b || (a !== undefined && b !== undefined && canonicalJson(a) === canonicalJson(b));

/** The words of an entry of a list, by the first of these that it has. */
const WORDS = ['label', 'words', 'text', 'name', 'field'];
/** What holds an entry together and says nothing by itself. */
const FORM = new Set([
  ...['id', 'n', 'from', 'type', 'required', 'route', 'check', 'connection', 'account', 'items', 'tool'],
]);

/**
 * What somebody changed between `was` and `is`, put on `clean`, which is `was` without a part that has to go. What they
 * set is theirs and stays, and what they left as it was does not come back. `lists`: a list counts by its entries, and
 * not as one value.
 */
export function rebased(was: Value, is: Value, clean: Value, lists: boolean): Value {
  if (same(was, is)) return clean;
  if (same(was, clean) || same(is, clean)) return is;
  if (isRecord(is) && (clean === undefined || isRecord(clean))) {
    const [from, onto] = [isRecord(was) ? was : {}, clean ?? {}];
    const all = [...new Set([...Object.keys(onto), ...Object.keys(is)])].flatMap((key) => {
      const v = rebased(from[key], is[key], onto[key], lists);
      return v === undefined ? [] : [[key, v] as const];
    });
    return all.length === 0 && clean === undefined ? undefined : Object.fromEntries(all);
  }
  if (lists && Array.isArray(is) && (clean === undefined || Array.isArray(clean)))
    return entries(Array.isArray(was) ? was : [], is, clean ?? []);
  return is;
}

function entries(was: readonly Json[], is: readonly Json[], clean: readonly Json[]): Json[] {
  const [from, onto, now] = [byName(was), byName(clean), byName(is)];
  const found = new Map<string, Json>();
  for (const [name, v] of now) {
    const [b, o] = [from.get(name), onto.get(name)];
    const stays = b === undefined ? v : o === undefined ? ownPart(b, v) : rebased(b, v, o, true);
    if (stays !== undefined) found.set(name, stays);
  }
  // What only the part that goes had taken out comes back to its place.
  const order = [...found.keys()];
  [...onto.keys()].forEach((name, i, names) => {
    if (from.has(name) || now.has(name)) return;
    const before = names.slice(0, i).findLast((x) => order.includes(x));
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, name);
    found.set(name, onto.get(name) ?? null);
  });
  return order.map((name) => found.get(name) ?? null);
}
function byName(all: readonly Json[]): Map<string, Json> {
  const found = new Map<string, Json>();
  for (const v of all) {
    const key = isRecord(v)
      ? ['id', 'name', 'text', 'field'].find((k) => typeof v[k] === 'string')
      : undefined;
    const name = isRecord(v) && key !== undefined ? String(v[key]) : canonicalJson(v);
    let n = 0;
    while (found.has(`${n}:${name}`)) n += 1;
    found.set(`${n}:${name}`, v);
  }
  return found;
}
/** Of an entry that has to go, what somebody has made of it since. With the words of it goes all of it. */
function ownPart(was: Json, is: Json): Value {
  if (!isRecord(was) || !isRecord(is)) return same(was, is) ? undefined : is;
  const key = WORDS.find((k) => is[k] !== undefined);
  if (key === undefined || same(was[key], is[key])) return undefined;
  return Object.fromEntries(Object.entries(is).filter(([k, v]) => FORM.has(k) || !same(was[k], v)));
}
