import type { Json } from '@xinu/proto';
import { keepAudience } from '../bots/import/brought.ts';
import type { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import { type People, handleFrom } from '../memory/people.ts';
import type { Tx } from '../store/index.ts';
import { sameHandle } from './addresses.ts';
import { addressIn, peopleOf } from './relations.ts';

export interface PeopleParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  /** L21, which owns the table. Without it a person is kept here by one address. */
  people: () => People | null;
}

/** The owner has said who somebody is, and that holds from now on. Gives the id of the person. */
export function confirm(
  t: Tx,
  o: PeopleParts,
  p: { space: string; handle: string; name?: string; entity?: string; audience: string; proposalId?: string },
): string {
  // Whoever was meant may have been joined to another since.
  const known = p.entity === undefined ? null : (o.people()?.get(t, p, p.entity)?.entityId ?? p.entity);
  const entity = known ?? personAt(t, o, p);
  const people = o.people();
  if (people !== null) return people.says(t, entity, p.audience).entityId;
  t.prepare('UPDATE entities SET audience = ?, audience_confirmed = 1 WHERE id = ? AND space = ?').run([
    ...[p.audience, entity, p.space],
  ]);
  keepAudience(t, entity, p.audience, p.proposalId);
  return entity;
}

function personAt(t: Tx, o: PeopleParts, p: { space: string; handle: string; name?: string }): string {
  const there = peopleOf(t, p.space).find((x) => x.handles.some((h) => sameHandle(h, p.handle)));
  if (there !== undefined) return there.id;
  // The name stands in the message or in what a bot made of it. The owner says who this is, and has typed no name.
  const handle = handleFrom(p.handle);
  const people = o.people();
  const made = people?.ensure(t, { space: p.space }, handle, p.name ?? null, 'agent');
  if (made != null) {
    people?.holdOn(t, made.entityId, handle);
    return made.entityId;
  }
  const id = o.newId('ent');
  const labels = { spaces: [p.space], private: false, untrusted: false, privateSources: [] };
  t.prepare(
    `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
     VALUES (?, ?, 'person', ?, ?, 0, 'agent', ?, ?)`,
  ).run([id, p.space, p.name ?? p.handle, JSON.stringify([p.handle]), JSON.stringify(labels), o.clock.now()]);
  return id;
}

/** The address is of somebody else, as the owner says. */
export function withoutHandle(t: Tx, entity: string, handle: string): void {
  const row = t.prepare('SELECT handles FROM entities WHERE id = ?').get([entity]);
  const left = (JSON.parse(String(row?.['handles'] ?? '[]')) as Json[]).filter((h) => {
    const address = addressIn(h);
    return address === null || !sameHandle(address, handle);
  });
  t.prepare('UPDATE entities SET handles = ? WHERE id = ?').run([JSON.stringify(left), entity]);
}
