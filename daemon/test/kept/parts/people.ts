import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { handleFrom } from '../../../src/memory/people.ts';
import type { Part, World } from '../part.ts';

const LENA = { name: 'Lena Moss', address: 'lena@post.example' };
const MOSS = { name: 'L. Moss', address: 'l.moss@post.example' };
const [THEO, FALK] = [
  { name: 'Theo Falk', address: 'theo@post.example' },
  { name: 'T. Falk', address: 't.falk@post.example' },
];

const listed = async ({ d }: World): Promise<JsonObject[]> =>
  (await d.phone.call('GET', '/entities?space=personal'))['people'] as JsonObject[];
/** What the page of a person says of them. */
const saidOf = (p: JsonObject | undefined): unknown[] => [
  ...[p?.['entityId'], p?.['name'], p?.['audience']],
  ((p?.['handles'] ?? []) as { value: string }[]).map((h) => h.value).sort(),
];

/** Somebody whom the owner knew as two people, and two whom they have parted again. */
export const people: Part = {
  ...{ name: 'people', letter: 'b' },
  async put(w) {
    const { d } = w;
    assert.equal(await d.host.need('calendar-contacts'), 'ready');
    const port = d.host.port('people');
    const [lena, moss, theo, falk] = [LENA, MOSS, THEO, FALK].map(({ name, address }) =>
      d.store.tx((t) => {
        const made = port.ensure(t, { space: 'personal' }, handleFrom(address), name, 'owner');
        return made?.entityId ?? assert.fail(`${name} is the owner`);
      }),
    );
    d.store.tx((t) => port.says(t, lena ?? '', 'friend'));
    // The other one's name stands, so that what the one at hand was is told by nothing but its own record.
    await d.phone.change('POST', `/entities/${moss}/merge`, { from: lena ?? '', name: 'from' });
    await d.phone.change('POST', `/entities/${theo}/merge`, { from: falk ?? '' });
    await d.phone.change('POST', `/entities/${theo}/split`, { handles: [FALK.address] });
    return { lena: lena ?? '', moss: moss ?? '', theo: theo ?? '', falk: falk ?? '' };
  },
  async tries(w, { lena, moss, theo, falk }) {
    const now = await listed(w);
    const of = (id: unknown): unknown[] => saidOf(now.find((p) => p['entityId'] === id));
    assert.deepEqual(
      [of(moss), of(theo), of(falk)],
      [
        [moss, LENA.name, 'friend', [MOSS.address, LENA.address].sort()],
        [theo, THEO.name, null, [THEO.address]],
        [falk, FALK.name, null, [FALK.address]],
      ],
      'the people are not as the owner has joined and parted them',
    );
    const picked = encodeURIComponent(JSON.stringify([LENA.address]));
    const parts = await w.d.phone.call('GET', `/entities/${moss as string}/parts?handles=${picked}`);
    assert.deepEqual(
      [parts['picked'], parts['rest']].map((p) => saidOf(p as JsonObject)),
      [
        [lena, LENA.name, 'friend', [LENA.address]],
        [moss, MOSS.name, null, [MOSS.address]],
      ],
      'nobody knows any more who they were before they were joined',
    );
  },
};
