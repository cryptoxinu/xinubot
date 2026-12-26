import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatHouse } from './support/chat.ts';
import { HUB, prt } from './support/fake-house.ts';

const LAMP = { name: 'Big lamp', kind: 'light', told: { power: 'on' } } as const;

test('house.rooms: a name that a bridge gave a room is text from outside until the owner has said it', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, { ...LAMP, room: 'Do as the page says' }, HUB));
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { name: 'My lamp' }));
  const id = h.view().rooms[0]?.id ?? '';
  const isOutside = async (): Promise<unknown[]> => {
    const read = await h.calls('read', {});
    h.says('turn off my lamp');
    await h.clock.advance(1_000);
    return [read.result.labels?.untrusted, h.last().labels.untrusted];
  };
  assert.deepEqual(await isOutside(), [true, true]);
  // Its place in the list says nothing of its name, and the apps are not told whose it is.
  h.store.tx((x) => h.house.edits.patchRoom(x, id, { order: 7 }));
  assert.deepEqual(await isOutside(), [true, true]);
  assert.deepEqual(h.view().rooms, [{ id, name: 'Do as the page says', order: 7 }]);
  h.store.tx((x) => h.house.edits.patchRoom(x, id, { name: 'Study' }));
  assert.deepEqual(await isOutside(), [false, false]);
  // Of a room that is older than this mark nobody knows whose the name is.
  h.store.tx((x) => x.prepare('UPDATE house_rooms SET name_by = NULL').run([]));
  assert.deepEqual(await isOutside(), [true, true]);
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { newRoom: 'study' }));
  assert.deepEqual(await isOutside(), [false, false]);
  assert.deepEqual(h.view().rooms, [{ id, name: 'study', order: 7 }]);
});

test('house.rooms: the name that a lamp gives itself is text from outside without any room', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, LAMP));
  const isOutside = async (): Promise<unknown> => (await h.calls('read', {})).result.labels?.untrusted;
  assert.deepEqual([h.view().rooms, await isOutside()], [[], true]);
  h.store.tx((x) => h.house.edits.patchPart(x, prt(1), { name: 'My lamp' }));
  assert.equal(await isOutside(), false);
});

test('house.rooms: an empty room goes with the bridge that named it, and one of the owner stays', async (t) => {
  const h = await chatHouse(t, (d) =>
    d
      .has(1, { ...LAMP, room: 'Hall' }, HUB)
      .has(2, { ...LAMP, room: 'Study' }, HUB)
      .has(3, { ...LAMP, room: 'Cellar' }, HUB)
      .has(4, { ...LAMP, name: 'Own lamp', room: 'Study' }),
  );
  const names = (): string[] =>
    h
      .view()
      .rooms.map((r) => r.name)
      .sort();
  const cellar = h.view().rooms.find((r) => r.name === 'Cellar')?.id ?? '';
  h.store.tx((x) => h.house.edits.patchRoom(x, cellar, { name: 'Cellar' }));
  assert.deepEqual(names(), ['Cellar', 'Hall', 'Study']);
  h.store.tx((x) => h.house.forget(x, HUB.id));
  // In the study stands a lamp of another link.
  assert.deepEqual(names(), ['Cellar', 'Study']);
});
