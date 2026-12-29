import type { Reader } from '../engine/rows.ts';
import { shownKey } from '../memory/predicates.ts';
import type { People } from '../memory/people.ts';
import { handleFrom } from '../memory/people-handles.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { NONE_VALUE } from '../memory/ledger.ts';
import { handleOf } from '../policy/case.ts';
import type { Tx } from '../store/index.ts';
import { isNamed } from './choose.ts';
import { deriveWays } from './derive.ts';
import { type Look, type Wanted, signsOf } from './signs.ts';
import {
  type Key,
  type Said,
  type Sign,
  type Way,
  type WayArea,
  AREAS,
  areaOf,
  keyIn,
  keyText,
} from './types.ts';
import type { NameOf } from './words.ts';

/** Before the key of a way in the predicate of a fact. */
const HEAD = 'way/';
export const predicateFor = (key: Key): string => `${HEAD}${keyText(key)}`;

/** `everyday`, `own`: of an answer in their own words, whether the reading found that other bots may know it. */
export type MarkState = 'removed' | 'off' | 'asked' | 'talking' | 'talked' | 'looked' | 'everyday' | 'own';
export const marksOf = (r: Reader, space: string, state: MarkState): Map<string, number> =>
  new Map(
    r
      .prepare('SELECT key, created_at FROM way_marks WHERE space = ? AND state = ?')
      .all([space, state])
      .map((m) => [String(m['key']), Number(m['created_at'])]),
  );
export function mark(t: Tx, m: { space: string; key: string; state: MarkState }, now: number): void {
  t.prepare(
    `INSERT INTO way_marks (space, key, state, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (space, key, state) DO UPDATE SET created_at = excluded.created_at`,
  ).run([m.space, m.key, m.state, now]);
}
export function unmark(t: Tx, m: { space: string; key: string; state: MarkState }): void {
  t.prepare('DELETE FROM way_marks WHERE space = ? AND key = ? AND state = ?').run([m.space, m.key, m.state]);
}

/** In the place of a key: all of it was removed then, and only what they did since counts. */
const ALL = '*';
export const removedAll = (t: Tx, space: string, now: number): void => {
  mark(t, { space, key: ALL, state: 'removed' }, now);
};

export interface Folk {
  personOf: Look['personOf'];
  nameOf: NameOf;
  whom: Look['whom'];
  /** Whether there is anybody to find. */
  hasAny: boolean;
}
/**
 * The people of one space. `words`: only those whom these name, as nothing is said of anybody else in a task. An address
 * is looked up in one list, as a search through the whole address book for each act takes too long.
 */
export function peopleIn(
  r: Reader,
  people: Pick<People, 'all' | 'get'> | null,
  space: string,
  words?: string,
): Folk {
  const ctx = { space };
  const get = (id: string) => people?.get(r, ctx, id) ?? null;
  const meant =
    words === undefined
      ? null
      : r
          .prepare('SELECT id, name FROM entities WHERE space = ? AND merged_into IS NULL')
          .all([space])
          .filter((p) => isNamed(words, String(p['name'])))
          .flatMap((p) => get(String(p['id'])) ?? []);
  let byAddress: Map<string, string | null> | null = null;
  const addresses = (): Map<string, string | null> => {
    if (byAddress !== null) return byAddress;
    byAddress = new Map();
    for (const { entityId, handles } of meant ?? people?.all(r, ctx) ?? [])
      for (const { value } of handles) {
        const address = handleOf(value);
        // The same name on two accounts can be two people, and then it says of neither who it was.
        const other = byAddress.get(address);
        byAddress.set(address, other === undefined || other === entityId ? entityId : null);
      }
    return byAddress;
  };
  const ids = new Map<string, string | null>();
  const isMeant = (id: string): boolean => meant === null || meant.some((p) => p.entityId === id);
  return {
    personOf(who) {
      if (!who.startsWith('ent_')) return addresses().get(handleOf(handleFrom(who).value)) ?? null;
      const known = ids.get(who);
      if (known !== undefined) return known;
      const id = get(who)?.entityId ?? null;
      const found = id !== null && isMeant(id) ? id : null;
      ids.set(who, found);
      return found;
    },
    nameOf: (id) => get(id)?.name ?? null,
    whom() {
      const ids = new Set((meant ?? people?.all(r, ctx) ?? []).map((p) => p.entityId));
      // What was kept of somebody before two entries became one stands under the old id.
      const merged = r
        .prepare('SELECT id FROM entities WHERE space = ? AND merged_into IS NOT NULL')
        .all([space])
        .map((p) => String(p['id']))
        .filter((id) => ids.has(get(id)?.entityId ?? ''));
      return {
        addresses: [...addresses()].flatMap(([address, id]) => (id === null ? [] : [address])),
        ids: [...ids, ...merged],
      };
    },
    hasAny: meant === null || meant.length > 0,
  };
}

/** What the owner said of it themselves: rows of memory, and nothing else holds them. `bot`: only what that one may know. */
export function saidOf(r: Reader, look: Pick<Look, 'space' | 'personOf'>, bot?: string): Said[] {
  return r
    .prepare(
      `SELECT f.id, f.predicate, f.value, f.valid_from, f.known_to, f.sensitivity FROM facts f WHERE f.scope = ? AND f.valid_to IS NULL
         AND f.origin = 'owner' AND f.predicate >= '${HEAD}' AND f.predicate < 'way0' AND f.value <> '${NONE_VALUE}'
         AND f.id NOT IN (${HIDDEN}) ORDER BY f.n`,
    )
    .all([`space:${look.space}`])
    .flatMap((f): Said[] => {
      const key = keyIn(shownKey(String(f['predicate'])).slice(HEAD.length));
      if (key === null) return [];
      if (bot !== undefined && typeof f['known_to'] === 'string') {
        if (!(JSON.parse(f['known_to']) as string[]).includes(bot)) return [];
      }
      const person = key.person === undefined ? undefined : look.personOf(key.person);
      if (person === null) return [];
      return [
        {
          key: { ...key, ...(person === undefined ? {} : { person }) },
          ...{ factId: String(f['id']), text: String(f['value']), at: Number(f['valid_from']) },
          ...(f['sensitivity'] === 'sensitive' ? { sensitive: true as const } : {}),
        },
      ];
    });
}

/**
 * The rows of memory with what they said of this, also those that gave way to a later one: a search shows these too. No
 * key: of everything. Without what they have had forgotten already.
 */
export const rowsOf = (r: Reader, look: Pick<Look, 'space' | 'personOf'>, key?: Key): string[] =>
  r
    .prepare(
      `SELECT f.id, f.predicate FROM facts f WHERE f.scope = ? AND f.predicate >= '${HEAD}' AND f.predicate < 'way0'
         AND f.origin = 'owner' AND f.value <> '${NONE_VALUE}' AND f.id NOT IN (${HIDDEN}) ORDER BY f.n`,
    )
    .all([`space:${look.space}`])
    .flatMap((f) => {
      const own = keyIn(shownKey(String(f['predicate'])).slice(HEAD.length));
      if (key === undefined) return [String(f['id'])];
      if (own === null) return [];
      const person = own.person === undefined ? null : look.personOf(own.person);
      const now = keyText({ ...own, ...(person === null ? {} : { person }) });
      return now === keyText(key) || keyText(own) === keyText(key) ? [String(f['id'])] : [];
    });

/** What the owner has set on the page: which areas are off, what was removed, and since when anything counts. */
export interface Rules {
  off: ReadonlySet<WayArea>;
  removed: ReadonlySet<string>;
  from: number;
}
export function rulesOf(r: Reader, space: string): Rules {
  const removed = marksOf(r, space, 'removed');
  const from = removed.get(ALL) ?? Number.NEGATIVE_INFINITY;
  removed.delete(ALL);
  return {
    off: new Set([...marksOf(r, space, 'off').keys()] as WayArea[]),
    removed: new Set(removed.keys()),
    from,
  };
}

export interface Known extends Rules {
  signs: Sign[];
  /** Without those that they said something of themselves. */
  ways: Way[];
  said: Said[];
  /** The risks that they know. What says them goes by them whatever is switched off here, and no run is told of them. */
  risks: Said[];
}
/**
 * All that is known today of how the owner decides in one space. An area that is off is not even read. `run`: only what
 * a run of this bot with these areas and tools can need.
 */
export function knownIn(look: Look, run?: { wanted: Wanted; areas: readonly WayArea[]; bot: string }): Known {
  const { r, space, now } = look;
  const rules = rulesOf(r, space);
  const isOpen = (a: WayArea): boolean => !rules.off.has(a);
  const all = saidOf(r, look, run?.bot);
  const areas = (run?.areas ?? AREAS).filter(isOpen);
  const risks = all.filter((s) => s.key.name === 'risk');
  const said = all.filter((s) => s.key.name !== 'risk' && areas.includes(areaOf(s.key)));
  const own = new Set(said.map((s) => keyText(s.key)));
  const wanted = run?.wanted ?? { areas: AREAS };
  const signs = signsOf(look, { ...wanted, areas: wanted.areas.filter(isOpen) }, rules.from);
  const ways = deriveWays(signs, now).filter((w) => !own.has(keyText(w.key)));
  return { ...rules, signs, ways, said, risks };
}
