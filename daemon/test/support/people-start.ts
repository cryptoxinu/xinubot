import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Origin } from '@xinu/proto';
import type { Handle } from '../../src/connectors/shared/handles.ts';
import { type Person, StoredPeople, handleFrom } from '../../src/memory/people.ts';
import { confirm } from '../../src/voices/people-rows.ts';
import { policyStart } from './policy-start.ts';

export const WORK = { space: 'work' };
export const mail = (x: string): Handle => handleFrom(`${x}@post.example`);

/** The people of an invented owner, with nothing of the daemon around them but its store. */
export async function peopleStart(t: TestContext) {
  const p = await policyStart(t);
  const divided: { name: string; said: string[] }[] = [];
  const joined: { id: string; added: string[] }[] = [];
  const people = new StoredPeople({
    ...{ clock: p.clock, newId: p.newId, own: () => ['sam@post.example'] },
    divided: (_, __, who, said) => void divided.push({ name: who.name, said: [...said] }),
  });
  people.onJoined((_, __, id, added) => void joined.push({ id, added: added.map((h) => h.value) }));
  const make = (name: string, handles: Handle[], space = 'work', origin: Origin = 'owner'): Person =>
    p.tx((x) => {
      const [first = mail('nobody'), ...more] = handles;
      const made = people.ensure(x, { space }, first, name, origin) ?? assert.fail('this is the owner');
      return more.reduce((_, h) => people.give(x, made.entityId, h), made);
    });
  /** As an answer on a draft and the page of a person do it. */
  const says = (id: string, audience: string, pin: string | null = null): void =>
    p.tx((x) => {
      const parts = { clock: p.clock, newId: p.newId, people: () => people };
      confirm(x, parts, { space: people.spaceOf(x, id), handle: '', entity: id, audience });
      if (pin !== null) people.pinVoice(x, id, pin);
    });
  const get = (id: string, space = 'work'): Person | null => p.read((r) => people.get(r, { space }, id));
  const values = (x: Person | null): string[] => (x?.handles ?? []).map((h) => h.value).sort();
  return { p, people, divided, joined, make, says, get, values };
}
