import type { EntityJoined, EntityNameSource, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Row } from '../store/index.ts';

/** Whose word on a name counts more. */
const RANK: readonly Origin[] = ['untrusted', 'system', 'agent', 'imported', 'owner'];
export const rank = (o: Origin): number => RANK.indexOf(o);

/** Of two who become one, whose name they have, and what decides it. The merge and what the owner reads before it both ask here. */
export function nameOfBoth(
  into: { name: string; origin: Origin },
  from: { origin: Origin },
): { isTheirs: boolean; because: EntityJoined['because'] } {
  if (into.name.includes('@')) return { isTheirs: true, because: 'address' };
  const by = rank(from.origin) - rank(into.origin);
  return { isTheirs: by > 0, because: by === 0 ? 'first' : 'source' };
}

const SOURCES: Partial<Record<Origin, EntityNameSource>> = {
  ...{ owner: 'owner', imported: 'address_book', agent: 'bot', untrusted: 'message' },
};
/** Where a name comes from. Nothing: the row does not say it. */
export function sourceOf(row: Row): { nameFrom?: EntityNameSource } {
  const nameFrom = SOURCES[row['origin'] as Origin];
  return nameFrom === undefined ? {} : { nameFrom };
}

const calledIn = (row: Row): { name: string; origin: Origin } => ({
  ...{ name: String(row['name']), origin: row['origin'] as Origin },
});
/** What the rows of these people say of their names: where each comes from, and which one stands if they were joined to `into`. */
export function namesOf(
  r: Reader,
  ids: readonly string[],
  into: string | null = null,
): (id: string) => { nameFrom?: EntityNameSource; joined?: EntityJoined } {
  const rows = new Map(
    r
      .prepare('SELECT id, name, origin FROM entities WHERE id IN (SELECT value FROM json_each(?))')
      .all([JSON.stringify(into === null ? ids : [...ids, into])])
      .map((row) => [String(row['id']), row]),
  );
  const first = into === null ? undefined : rows.get(into);
  return (id) => {
    const row = rows.get(id);
    if (row === undefined) return {};
    if (first === undefined || id === into) return sourceOf(row);
    const { isTheirs, because } = nameOfBoth(calledIn(first), calledIn(row));
    return { ...sourceOf(row), joined: { name: String((isTheirs ? row : first)['name']), because } };
  };
}
