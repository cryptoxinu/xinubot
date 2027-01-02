import type { EntityJoined, EntityNameSource, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Row } from '../store/index.ts';
import { entriesIn } from './people-handles.ts';

/** Whose word on a name counts more. */
const RANK: readonly Origin[] = ['untrusted', 'system', 'agent', 'imported', 'owner'];
export const rank = (o: Origin): number => RANK.indexOf(o);

/** How somebody is called, on whose word, and whether an address only stands in the place of a name. */
export interface Called {
  name: string;
  origin: Origin;
  isAddress: boolean;
}
export const calledBy = (
  { name, origin }: { name: string; origin: Origin },
  handles: readonly { value: string }[],
): Called => ({
  ...{ name, origin },
  // A name that the owner gave can have an "@" in it. Only the very address that somebody has is none.
  isAddress: handles.some((h) => h.value === name) || (origin !== 'owner' && name.includes('@')),
});
export const calledIn = (row: Row): Called =>
  calledBy({ name: String(row['name']), origin: row['origin'] as Origin }, entriesIn(row['handles']));
/** The owner gave them this name themself, and it stands (R-609, point 10). */
export const isGiven = (c: Called): boolean => c.origin === 'owner' && !c.isAddress;
/** The owner gave each of the two a name of its own, so only they can say which one stands. */
export const areBothGiven = (a: Called, b: Called): boolean => isGiven(a) && isGiven(b) && a.name !== b.name;

/** Of two who become one, whose name they have, and what decides it. The merge and what the owner reads before it both ask here. */
export function nameOfBoth(
  into: Called,
  from: Called,
): { isTheirs: boolean; because: EntityJoined['because'] } {
  if (into.isAddress) return { isTheirs: true, because: 'address' };
  if (from.isAddress) return { isTheirs: false, because: 'address' };
  if (areBothGiven(into, from)) return { isTheirs: false, because: 'both_given' };
  const by = rank(from.origin) - rank(into.origin);
  return { isTheirs: by > 0, because: by === 0 ? 'first' : 'source' };
}

const SOURCES: Partial<Record<Origin, EntityNameSource>> = {
  ...{ owner: 'owner', imported: 'address_book', agent: 'bot', untrusted: 'message' },
};
/** On whose word something is. Nothing: a program made it, and nobody wrote down from what. */
export const sourceIn = (origin: Origin): EntityNameSource | undefined => SOURCES[origin];
/** Where a name comes from. Nothing: the row does not say it. */
export function sourceOf(row: Row): { nameFrom?: EntityNameSource } {
  const nameFrom = sourceIn(row['origin'] as Origin);
  return nameFrom === undefined ? {} : { nameFrom };
}

/** What the rows of these people say of their names: where each comes from, and which one stands if they were joined to `into`. */
export function namesOf(
  r: Reader,
  ids: readonly string[],
  into: string | null = null,
): (id: string) => { nameFrom?: EntityNameSource; joined?: EntityJoined } {
  const rows = new Map(
    r
      .prepare('SELECT id, name, origin, handles FROM entities WHERE id IN (SELECT value FROM json_each(?))')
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
