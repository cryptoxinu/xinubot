import type { Reader } from '../../engine/rows.ts';
import type { TaskJson, TaskSource } from '../schema/types.ts';
import { placeNamed, together } from './words.ts';

/** A company code and a member number. A login opens a place and lowers no price there. */
const CODES = ['code', 'membership'];
/** "Cars at Rondo with my company codes": the owner's own words for it. */
const OWN_CODES = /(?<!\p{L})(?:with|using|use) (?:my|our) (?:\p{L}+ ){0,2}codes?(?!\p{L})/iu;

/** Which places of a task have a code of the owner. */
export interface Codes {
  has: ReadonlySet<string>;
  /** Those that they want done with a code, and for which the vault has none. */
  wanted: TaskSource[];
}
export const NO_CODES: Codes = { has: new Set(), wanted: [] };

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const hostOf = (address: string | undefined): string | undefined =>
  URL.parse(address ?? '')?.host.replace(/^www\./u, '');

const nameOf = (s: TaskSource): string => placeNamed(s.label.replace(/\s+/g, ' ').trim());
/** The places at which the owner said that they use a code of theirs. */
function meantIn(task: Pick<TaskJson, 'sources' | 'steps'>): Set<TaskSource> {
  const said = task.steps.filter((s) => OWN_CODES.test(s.text));
  const isNamed = (s: TaskSource): boolean =>
    said.some((x) => x.source === s.id || x.text.includes(nameOf(s)));
  // "Cars at Rondo, Kestrel and Wayline with my codes" is of all three.
  return new Set(together(task.sources).flatMap((of) => of.slice(0, of.findLastIndex(isNamed) + 1)));
}

/**
 * A task with a reference to each code that is kept for the very site of a place where the owner uses one (rules 75 and
 * 108). A reference that is there stays the one. `only`: of this item alone. `isNew`: whether anything came to it.
 */
export function withCodes(
  r: Reader,
  space: string,
  task: TaskJson,
  only?: string,
): { task: TaskJson; isNew: boolean } {
  const meant = meantIn(task);
  if (meant.size === 0) return { task, isNew: false };
  const kept = r
    .prepare(
      `SELECT id, places FROM vault_items WHERE space = ? AND state = 'in_force' AND origin IN ('owner', 'sheet')
         AND kind IN (SELECT value FROM json_each(?)) ORDER BY id`,
    )
    .all([space, JSON.stringify(CODES)])
    .map((x) => ({
      item: String(x['id']),
      origins: (JSON.parse(String(x['places'])) as { origin?: string }[]).map((p) => p.origin),
    }));
  const ids = new Set(kept.map((x) => x.item));
  let isNew = false;
  const sources = task.sources.map((s): TaskSource => {
    if (s.origin === undefined || !meant.has(s) || s.items?.some((i) => ids.has(i)) === true) return s;
    const its = kept.filter((x) => x.origins.includes(s.origin) && (only === undefined || x.item === only));
    if (its.length === 0) return s;
    isNew = true;
    return { ...s, items: [...new Set([...(s.items ?? []), ...its.map((x) => x.item)])] };
  });
  return isNew ? { task: { ...task, sources }, isNew } : { task, isNew };
}

/**
 * Place by place, by what the vault of the space has: a code that the task refers to, or one of that name or site where
 * the owner has said that they use theirs there.
 */
export function codesOf(r: Reader, space: string, task: Pick<TaskJson, 'sources' | 'steps'>): Codes {
  const items = r
    .prepare(
      `SELECT id, title, places FROM vault_items WHERE space = ? AND state <> 'removed'
         AND kind IN (SELECT value FROM json_each(?))`,
    )
    .all([space, JSON.stringify(CODES)])
    .map((x) => ({
      ...{ id: String(x['id']), title: letters(String(x['title'])) },
      hosts: (JSON.parse(String(x['places'])) as { origin?: string }[]).map((p) => hostOf(p.origin)),
    }));
  const meant = meantIn(task);
  const has = new Set<string>();
  const wanted: TaskSource[] = [];
  for (const s of task.sources) {
    const [name, isSaid] = [nameOf(s), meant.has(s)];
    const host = hostOf(s.origin);
    const isOfIt = ({ title, hosts }: (typeof items)[number]): boolean =>
      (letters(name).length > 2 && title.includes(letters(name))) ||
      (host !== undefined && hosts.includes(host));
    if (items.some((i) => s.items?.includes(i.id) === true || (isSaid && isOfIt(i)))) has.add(s.id);
    else if (isSaid) wanted.push(s);
  }
  return { has, wanted };
}
