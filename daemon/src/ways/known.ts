import type { Reader } from '../engine/rows.ts';
import { shownKey } from '../memory/predicates.ts';
import type { People } from '../memory/people.ts';
import { handleFrom } from '../memory/people-handles.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { NONE_VALUE } from '../memory/ledger.ts';
import type { Tx } from '../store/index.ts';
import { deriveWays } from './derive.ts';
import { type Look, signsOf } from './signs.ts';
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

export type MarkState = 'removed' | 'off' | 'asked' | 'talking' | 'talked' | 'looked';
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

/** The people of one space, each looked up once. */
export function peopleIn(
  r: Reader,
  people: Pick<People, 'byHandle' | 'get'> | null,
  space: string,
): { personOf: Look['personOf']; nameOf: NameOf } {
  const ids = new Map<string, string | null>();
  const ctx = { space };
  const get = (id: string) => people?.get(r, ctx, id) ?? null;
  const find = (who: string): string | null =>
    (who.startsWith('ent_') ? get(who) : people?.byHandle(r, ctx, handleFrom(who)))?.entityId ?? null;
  return {
    personOf(who) {
      const known = ids.get(who);
      if (known !== undefined) return known;
      const id = who.trim() === '' ? null : find(who);
      ids.set(who, id);
      return id;
    },
    nameOf: (id) => get(id)?.name ?? null,
  };
}

/** What the owner said of it themselves: rows of memory, and nothing else holds them. `bot`: only what that one may know. */
export function saidOf(r: Reader, look: Pick<Look, 'space' | 'personOf'>, bot?: string): Said[] {
  return r
    .prepare(
      `SELECT f.id, f.predicate, f.value, f.valid_from, f.known_to FROM facts f WHERE f.scope = ? AND f.valid_to IS NULL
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
        },
      ];
    });
}

export interface Known {
  signs: Sign[];
  /** Without those that they said something of themselves. */
  ways: Way[];
  said: Said[];
  /** The risks that they know. What says them goes by them whatever is switched off here, and no run is told of them. */
  risks: Said[];
  off: Set<WayArea>;
  removed: Set<string>;
}
/** All that is known today of how the owner decides in one space, in these areas. An area that is off is not even read. */
export function knownIn(look: Look, areas: readonly WayArea[] = AREAS, bot?: string): Known {
  const { r, space, now } = look;
  const off = new Set([...marksOf(r, space, 'off').keys()] as WayArea[]);
  const removed = new Set(marksOf(r, space, 'removed').keys());
  const open = areas.filter((a) => !off.has(a));
  const all = saidOf(r, look, bot);
  const risks = all.filter((s) => s.key.name === 'risk');
  const said = all.filter((s) => s.key.name !== 'risk' && open.includes(areaOf(s.key)));
  const own = new Set(said.map((s) => keyText(s.key)));
  const signs = signsOf(look, open);
  const ways = deriveWays(signs, now).filter((w) => !own.has(keyText(w.key)));
  return { signs, ways, said, risks, off, removed };
}
