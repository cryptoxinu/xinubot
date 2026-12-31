import type { Json } from '@xinu/proto';
import { keepAudience } from '../bots/import/brought.ts';
import type { Proposal, ProposalDraft } from '../bots/proposals.ts';
import { shownHandle } from '../connectors/shared/handles.ts';
import type { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import { type People, handleFrom } from '../memory/people.ts';
import type { Tx } from '../store/index.ts';
import { sameHandle } from './addresses.ts';
import type { AudienceChange } from './people.ts';
import { addressIn, peopleOf } from './relations.ts';

export interface PeopleParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  /** L21, which owns the table. Without it a person is kept here by one address. */
  people: () => People | null;
}

/** A yes belongs to the person and address on the card, even when two names read alike. */
export function refreshAudience(
  t: Tx,
  p: Proposal,
  offered: (space: string) => readonly string[],
): ProposalDraft | null | undefined {
  const was = p.change as unknown as AudienceChange;
  const { space, audience } = was;
  const all = peopleOf(t, space);
  const holder = all.find((one) => one.handles.some((h) => sameHandle(h, was.handle)));
  if (holder === undefined && was.entity === undefined) return undefined;
  const active = holder !== undefined && !holder.old.some((h) => sameHandle(h, was.handle));
  if (active && holder.id === was.entity && (was.name === undefined || holder.name === was.name))
    return undefined;
  const now = active ? holder : all.find((one) => one.id === was.entity);
  if (now === undefined) return null;
  const handle = active ? was.handle : now.handles.find((h) => !now.old.includes(h));
  if (handle === undefined) return null;
  const { id: entity, name } = now;
  const { threadId, runId, bot } = p.source as ProposalDraft['source'];
  const choices = [...offered(space)];
  const suggested = audience !== undefined && choices.includes(audience) ? audience : undefined;
  const address = shownHandle(handleFrom(handle));
  const who = `${name}, ${address}`;
  const reason =
    active && was.entity !== undefined && was.entity !== entity
      ? 'This address now belongs to someone else.'
      : 'The contact details changed.';
  const tainted = p.tainted || !now.isKnown;
  return {
    kind: 'audience',
    target: `people/${handle}`,
    origin: p.origin,
    tainted,
    spaces: threadId === undefined ? [] : [space],
    labels: { spaces: [space], private: true, untrusted: tainted, privateSources: [`contact:${entity}`] },
    source: {
      space,
      entity,
      choices,
      ...(threadId === undefined ? {} : { threadId }),
      ...(runId === undefined ? {} : { runId }),
      ...(bot === undefined ? {} : { bot }),
    },
    change: { space, entity, name, handle, ...(suggested === undefined ? {} : { audience: suggested }) },
    diff: `${who}\n${reason}\n${suggested === undefined ? '' : `Suggested: ${suggested}\n`}`,
    oneLine: `${reason} Who is ${name} (${address}) to you?`,
  };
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
  const id = people === null ? entity : people.says(t, entity, p.audience).entityId;
  if (people === null)
    t.prepare('UPDATE entities SET audience = ?, audience_confirmed = 1 WHERE id = ? AND space = ?').run([
      ...[p.audience, id, p.space],
    ]);
  keepAudience(t, id, p.audience, p.proposalId);
  return id;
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
