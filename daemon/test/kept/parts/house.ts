import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HouseView } from '@xinu/proto';
import { simulatedHouse } from '../../../../fakes/house/index.ts';
import { PLACE } from '../../../src/house/simulated-host.ts';
import { now, pair, view } from '../../house/support/with-daemon.ts';
import { until } from '../../support/model-lab.ts';
import type { Part } from '../part.ts';

const ROOM = 'Study';
const SCENE = 'Reading';
/** What the owner calls the lamp when they talk. */
const CALLED = 'the crooked one';
/** What they change in the later build. */
const [LATER_NAME, LATER_ROOM, LATER_SCENE] = ['Floor lamp', 'Attic', 'Evening'];

const lampIn = (h: HouseView): { name: string | undefined; room: string | undefined } => {
  const [part] = h.parts;
  return { name: part?.name, room: h.rooms.find((r) => r.id === part?.room)?.name };
};

/** A lamp in a room. The simulated house is gone afterwards, as it is for a Mac that was carried away. */
export const house: Part = {
  ...{ name: 'house', letter: 'b' },
  async put({ d }) {
    const home = await simulatedHouse();
    const place = join(d.root, 'house', PLACE);
    try {
      await view(d);
      let wrote = -Infinity;
      await until('the server is at home', () => {
        // A watch of a folder begins a little after it was asked for, and misses what was written until then.
        if (performance.now() - wrote > 500) {
          wrote = performance.now();
          writeFileSync(place, JSON.stringify({ hub: home.hub.port }));
        }
        return now(d).place === 'here';
      });
      const lamp = await home.lamp('Desk lamp');
      assert.equal((await pair(d, lamp.code)).state, 'added');
      const [part] = (await view(d)).parts;
      await d.phone.change('PATCH', `/house/parts/${part?.id ?? ''}`, { newRoom: ROOM });
      await d.phone.change('POST', '/house/read', { part: part?.id ?? '' });
      const found = lampIn(await view(d));
      assert.equal(found.room, ROOM);
      await d.phone.change('POST', '/house/scenes', { name: SCENE });
      d.host.store.tx((t) => {
        d.host.port('house').edits.alias(t, CALLED, part?.id ?? '');
      });
      return { name: found.name ?? '' };
    } finally {
      await d.host.port('house').end();
      rmSync(place, { force: true });
      await home.close();
    }
  },
  async tries({ d }, { name }) {
    const its = await view(d);
    assert.deepEqual(lampIn(its), { name, room: ROOM });
    assert.deepEqual(
      its.groups.map((g) => [g.name, g.kind, g.members.length]),
      [[SCENE, 'scene', 1]],
    );
    const { lines } = await d.phone.call('GET', '/memory/search?space=personal');
    assert.match(
      JSON.stringify(lines),
      /crooked one[^{}]*Desk lamp/,
      'another word for the lamp is forgotten',
    );
  },
  /** `tries` then finds the house as it was before. */
  async between({ d }) {
    const { parts, groups } = await view(d);
    const [part] = parts;
    const change = { name: LATER_NAME, newRoom: LATER_ROOM };
    await d.phone.change('PATCH', `/house/parts/${part?.id ?? ''}`, change);
    // A new scene needs a lamp that answers, and this house is gone.
    await d.phone.change('PATCH', `/house/groups/${groups[0]?.id ?? ''}`, { name: LATER_SCENE });
    const its = await view(d);
    assert.deepEqual(lampIn(its), { name: LATER_NAME, room: LATER_ROOM });
    assert.deepEqual(
      its.groups.map((g) => g.name),
      [LATER_SCENE],
    );
    return {};
  },
};
