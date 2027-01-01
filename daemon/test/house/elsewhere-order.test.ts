import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { switchCamera } from '../../src/house/cameras.ts';
import { NAME, PHONE, PORCH } from './support/camera.ts';
import { chatHouse } from './support/chat.ts';
import { AT_LAKE, HERE, acts, twoDoors as doors, unlock } from './support/doors.ts';
import { type FakePart, LAKE, THERE, prt } from './support/fake-house.ts';

// R-683 beside R-709 and R-726: with two houses an order, a "Never", a look and a scene are each about one of them.

const UNLOCK = unlock(AT_LAKE);

test('house.elsewhere.order: over Never a door is asked about once, and only in the house that they named', async (t) => {
  const h = await doors(t);
  h.never();
  const SAID = 'would you be so kind and unlock the front door for the plumber';
  await assert.rejects(h.calls('act', UNLOCK, { said: SAID }), /set Front door to Never/);
  assert.deepEqual(h.cards(), []);
  await h.calls('act', UNLOCK, { said: `${SAID} at the lake house` });
  const { body } = h.last();
  assert.match(body.line, /Lake house.*You chose Never, so this applies only once\.$/);
  assert.deepEqual(body.ask, {
    kind: 'sign',
    parts: [prt(11)],
    set: [{ ability: 'lock', value: 'unlocked' }],
  });
  assert.deepEqual(h.opened(), [[], []]);
});

test('house.elsewhere.order: after "In which house?" their own words are an order, and unproved ones are none', async (t) => {
  const h = await doors(t);
  const answered = (at: ReturnType<typeof h.wrote>) => {
    assert.equal(h.says('unlock the front door', { at }), true);
    const { id, body } = h.last();
    assert.equal(body.ask?.kind, 'house');
    h.taps(id, { action: 'house', home: LAKE });
    const { ask } = h.last().body;
    return [ask?.kind, ask?.parts, ask?.ordered];
  };
  const own = h.wrote('unlock the front door');
  assert.deepEqual(answered(own), ['sign', [prt(11)], true]);
  const closed = h.wrote('unlock the front door', undefined, h.fresh(), 'closed:siri');
  assert.deepEqual(answered(closed), ['sign', [prt(11)], undefined]);
  assert.deepEqual(h.opened(), [[], []]);
});

test('house.elsewhere.order: a choice of the house is as old as the order it belongs to, however quick the tap', async (t) => {
  const h = await doors(t);
  h.always();
  const asked = (): string => {
    assert.equal(
      h.says('unlock the front door', { at: h.wrote('unlock the front door', undefined, h.fresh()) }),
      true,
    );
    assert.equal(h.last().body.ask?.kind, 'house');
    return h.last().id;
  };
  const late = asked();
  await h.clock.advance(3 * 60_000);
  h.taps(late, { action: 'house', home: LAKE });
  await h.clock.advance(1_000);
  const { ask } = h.last().body;
  assert.deepEqual([ask?.kind, ask?.parts, ask?.ordered], ['sign', [prt(AT_LAKE)], undefined]);
  assert.deepEqual(h.opened(), [[], []]);

  h.taps(asked(), { action: 'house', home: LAKE });
  await h.clock.advance(1_000);
  assert.deepEqual(h.opened(), [[], ['act lock "unlocked" signed']]);
});

test('house.elsewhere.order: an order over Never that waited for the Mac says so when it asks for the signature', async (t) => {
  const h = await doors(t);
  h.never();
  h.lakeHost.moves(null);
  await h.house.homes.of(LAKE).keeper.settle();
  assert.equal(h.says('unlock the front door at the lake house'), true);
  assert.match(h.last().body.line, /ask for your signature/);
  h.lakeHost.moves('lake');
  await h.house.homes.of(LAKE).keeper.settle();
  await h.clock.advance(21_000);
  const { line, ask } = h.last().body;
  assert.match(line, /is back\. .*You chose Never, so this applies only once\.$/);
  assert.deepEqual([ask?.kind, ask?.parts, acts(h.lake)], ['sign', [prt(11)], []]);
});

/** A camera of one name in each house, switched on by the owner, and what the reader was given to compare. */
async function cameras(t: TestContext, here: FakePart = PORCH, there: FakePart = PORCH) {
  const seen: unknown[] = [];
  const h = await chatHouse(
    t,
    (d) => void d.has(HERE, here),
    (d) => void d.has(AT_LAKE, there, THERE),
    (q) => {
      seen.push(q.target['cameras']);
      return Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] });
    },
  );
  h.store.tx((x) => {
    x.prepare("UPDATE house_parts SET name_by = 'owner'").run([]);
    const body = { v: 1, expiresAt: 0, epoch: 1, deviceId: PHONE, nonce: 'n' } as const;
    for (const [n, { name, kind }] of [
      [HERE, here],
      [AT_LAKE, there],
    ] as const)
      if (kind === 'camera')
        switchCamera(
          x,
          { ...body, kind: 'house_camera', part: prt(n), name, on: true },
          PHONE,
          h.clock.now(),
        );
  });
  return { ...h, seen };
}

test('house.elsewhere.look: a look is for the cameras of one house, and the reader sees no other', async (t) => {
  const { seen, ...h } = await cameras(t);
  const said = 'look through the porch camera at the lake house';
  await assert.rejects(h.calls('look', { part: prt(HERE) }, { said }), /a camera in another house/);
  await assert.rejects(
    h.calls('look', { part: prt(AT_LAKE) }, { said: 'look through the porch camera' }),
    /which house/,
  );
  assert.deepEqual(seen, []);
  await assert.rejects(h.calls('look', { part: prt(AT_LAKE) }, { said }), /to the owner alone, in Rooms/);
  assert.deepEqual(seen, [[{ part: prt(AT_LAKE), name: NAME, on: true, house: 'Lake house' }]]);
});

test('house.elsewhere.look: a house that is named comes before a room of that name at home', async (t) => {
  const { seen, ...h } = await cameras(t, { ...PORCH, room: 'Office' });
  assert.ok(h.view().rooms.some((r) => r.name === 'Office' && r.home === undefined));
  h.store.tx((x) => x.prepare("UPDATE house_homes SET name = 'Office' WHERE id = ?").run([LAKE]));
  const said = 'look through the porch camera at the office';
  await assert.rejects(h.calls('look', { part: prt(HERE) }, { said }), /a camera in another house/);
  assert.deepEqual(seen, []);
  await assert.rejects(h.calls('look', { part: prt(AT_LAKE) }, { said }), /to the owner alone, in Rooms/);
  assert.deepEqual(seen, [[{ part: prt(AT_LAKE), name: NAME, on: true, house: 'Office' }]]);
});

test('house.elsewhere.look: a house that is named and has no camera borrows none from a room of its name', async (t) => {
  const lamp: FakePart = { name: 'Shed lamp', kind: 'light', told: { power: 'on', level: 40 } };
  const { seen, ...h } = await cameras(t, { ...PORCH, room: 'Office' }, lamp);
  h.store.tx((x) => x.prepare("UPDATE house_homes SET name = 'Office' WHERE id = ?").run([LAKE]));
  const said = 'Look through the porch camera at the Office';
  await assert.rejects(h.calls('look', { part: prt(HERE) }, { said }), /which house/);
  assert.deepEqual(seen, []);
});

test('house.elsewhere.scene: each house keeps its own scene of one name, and saving one leaves the other', async (t) => {
  const lamp = (name: string): FakePart => ({ name, kind: 'light', told: { power: 'on', level: 40 } });
  const h = await chatHouse(
    t,
    (d) => void d.has(HERE, lamp('Desk lamp')),
    (d) => void d.has(AT_LAKE, lamp('Shed lamp'), THERE),
  );
  const scenes = (name: string): string[][] =>
    h
      .view()
      .groups.filter((g) => g.name.toLowerCase() === name.toLowerCase())
      .map((g) => g.members.map((m) => m.part));
  h.store.tx((x) => h.house.edits.saveScene(x, 'Evening', [prt(HERE)]));
  const [home] = h.view().groups;
  await h.calls('save', { name: 'Evening' }, { said: 'save this as evening at the lake house' });
  assert.deepEqual(scenes('Evening').toSorted(), [[prt(HERE)], [prt(AT_LAKE)]]);
  assert.deepEqual(
    h.view().groups.find((g) => g.id === home?.id),
    home,
  );

  // The scene that is meant runs, and nothing of the other house.
  h.driver.tells(HERE, 'power', 'off');
  h.lake.tells(AT_LAKE, 'power', 'off');
  await h.clock.advance(100);
  await h.calls('scene', { name: 'Evening' }, { said: 'evening at the lake house' });
  assert.deepEqual(acts(h.driver), []);
  assert.ok(acts(h.lake).includes('act power "on"'), acts(h.lake).join());

  // One over both houses keeps what it holds of the other.
  h.store.tx((x) => h.house.edits.saveScene(x, 'Dinner', [prt(HERE), prt(AT_LAKE)]));
  h.store.tx((x) => h.house.edits.saveScene(x, 'Dinner', [prt(AT_LAKE)]));
  assert.deepEqual(
    scenes('Dinner').map((m) => m.toSorted()),
    [[prt(HERE), prt(AT_LAKE)]],
  );
});
