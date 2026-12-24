import type { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { PeopleJoin } from './ports.ts';
import { peopleOf, sameHandle } from './relations.ts';

export interface PeopleParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  /** L21, which owns the table. Without it a person is kept here by one address. */
  people: () => PeopleJoin | null;
}

/** The owner has said who somebody is, and that holds from now on. Gives the id of the person. */
export function confirm(
  t: Tx,
  o: PeopleParts,
  p: { space: string; handle: string; name?: string; entity?: string; audience: string },
): string {
  const entity = p.entity ?? personAt(t, o, p);
  t.prepare('UPDATE entities SET audience = ?, audience_confirmed = 1 WHERE id = ? AND space = ?').run([
    ...[p.audience, entity, p.space],
  ]);
  return entity;
}

function personAt(t: Tx, o: PeopleParts, p: { space: string; handle: string; name?: string }): string {
  const there = peopleOf(t, p.space).find((x) => x.handles.some((h) => sameHandle(h, p.handle)));
  if (there !== undefined) return there.id;
  const made = o.people()?.ensure(t, { space: p.space }, p.handle, p.name ?? null, 'owner');
  if (made !== undefined) return made.entityId;
  const id = o.newId('ent');
  const labels = { spaces: [p.space], private: false, untrusted: false, privateSources: [] };
  t.prepare(
    `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
     VALUES (?, ?, 'person', ?, ?, 0, 'owner', ?, ?)`,
  ).run([id, p.space, p.name ?? p.handle, JSON.stringify([p.handle]), JSON.stringify(labels), o.clock.now()]);
  return id;
}
