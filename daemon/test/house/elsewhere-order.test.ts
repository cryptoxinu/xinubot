import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { switchCamera } from '../../src/house/cameras.ts';
import { NAME, PHONE, PORCH } from './support/camera.ts';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, LAKE, THERE, prt } from './support/fake-house.ts';
import { ownerOf } from './support/owner.ts';

// R-683 beside R-709 and R-726: with two houses an order, a "Never" and a look are each about one of them.

const DOOR = { name: 'Front door', kind: 'lock', told: { lock: 'locked' } } as const;
const UNLOCK = { parts: [prt(11)], ability: 'lock', value: 'unlocked' };
const acts = (d: FakeDriver): string[] => d.asked.filter((a) => a.startsWith('act'));

/** A front door in each of the two houses. */
async function doors(t: TestContext) {
  const h = await chatHouse(
    t,
    (d) => void d.has(1, DOOR),
    (d) => void d.has(11, DOOR, THERE),
  );
  h.store.tx((x) => x.prepare("UPDATE house_parts SET name_by = 'owner'").run([]));
  ownerOf(h);
  return {
    ...h,
    never: () => h.store.tx((x) => h.house.edits.patchPart(x, prt(11), { choice: 'never' })),
  };
}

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
  assert.deepEqual([acts(h.driver), acts(h.lake)], [[], []]);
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
  assert.deepEqual([acts(h.driver), acts(h.lake)], [[], []]);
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

test('house.elsewhere.look: a look is for the cameras of one house, and the reader sees no other', async (t) => {
  const seen: unknown[] = [];
  const h = await chatHouse(
    t,
    (d) => void d.has(1, PORCH),
    (d) => void d.has(11, PORCH, THERE),
    (q) => {
      seen.push(q.target['cameras']);
      return Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [] });
    },
  );
  h.store.tx((x) => {
    x.prepare("UPDATE house_parts SET name_by = 'owner'").run([]);
    const body = { v: 1, expiresAt: 0, epoch: 1, deviceId: PHONE, nonce: 'n' } as const;
    for (const n of [1, 11])
      switchCamera(
        x,
        { ...body, kind: 'house_camera', part: prt(n), name: NAME, on: true },
        PHONE,
        h.clock.now(),
      );
  });
  const said = 'look through the porch camera at the lake house';
  await assert.rejects(h.calls('look', { part: prt(1) }, { said }), /a camera in another house/);
  await assert.rejects(
    h.calls('look', { part: prt(11) }, { said: 'look through the porch camera' }),
    /which house/,
  );
  assert.deepEqual(seen, []);
  await assert.rejects(h.calls('look', { part: prt(11) }, { said }), /to the owner alone, in Rooms/);
  assert.deepEqual(seen, [[{ part: prt(11), name: NAME, on: true, house: 'Lake house' }]]);
});
