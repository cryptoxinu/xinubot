import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toldBy } from '../../src/house/local/matter/map.ts';
import { chatHouse, jsonOf } from './support/chat.ts';
import { type FakePart, fakeHouse, prt } from './support/fake-house.ts';

// R-537: what nobody can say now is never called locked or closed, whoever fell silent: the thing or the program.

const door: FakePart = { name: 'Front door', kind: 'lock', told: { lock: 'locked' } };
const garage = (position: number): FakePart => ({
  ...{ name: 'Garage door', kind: 'garage', told: { cover: { position, moving: false } } },
});
const lamp: FakePart = { name: 'Lamp', kind: 'light', told: { power: 'on' } };
const SENT = () => Promise.resolve('sent' as const);

test('house.certain: with its program gone no door is of now at once, and the rest after 5 seconds', async (t) => {
  const h = await fakeHouse(t, { named: true, has: (d) => d.has(1, door).has(2, lamp).has(3, garage(0)) });
  const reaches = () => h.view().parts.map((p) => p.reach);
  assert.deepEqual(reaches(), ['ok', 'ok', 'ok']);
  h.host.isBroken = true;
  h.live.last.clear();
  h.host.dies();
  const gone = h.clock.now();
  await h.clock.advance(1);
  assert.deepEqual(reaches(), ['lost', 'ok', 'lost']);
  assert.equal(h.part(1)?.since, gone, 'the time of the last moment at which it was known');
  assert.equal(h.part(1)?.state[0]?.value, 'locked', 'its last word stays');
  assert.equal(h.live.last.get('')?.again, true, 'who looks at it is told at once');
  assert.equal(h.view().line, '1 thing is on.');
  await h.clock.advance(5_000);
  assert.deepEqual(reaches(), ['lost', 'lost', 'lost']);
  assert.deepEqual([h.view().line, h.view().counts.on], ['Reconnecting to the house', 0]);
  await h.clock.advance(600_000);
  assert.deepEqual(reaches(), ['lost', 'lost', 'lost']);
  assert.equal(h.part(1)?.since, gone);
  // Nothing of it was written down, and with the program all of it is of now again.
  h.host.isBroken = false;
  h.live.last.clear();
  await h.clock.advance(61_000);
  assert.deepEqual(reaches(), ['ok', 'ok', 'ok']);
  assert.equal(h.live.last.get('')?.again, true);
  assert.equal(h.live.last.get('')?.line, '1 thing is on. The front door is locked.');
});

test('house.certain: after a restart no door is of now before the program has said so', async (t) => {
  const h = await fakeHouse(t, { named: true, has: (d) => d.has(1, door).has(2, lamp) });
  const told = h.part(1)?.state[0]?.at;
  await h.house.end();
  await h.clock.advance(8 * 3_600_000);
  h.host.isBroken = true;
  const again = h.make();
  const view = () => h.store.readTx((r) => again.view(r));
  assert.deepEqual(
    view().parts.map((p) => p.reach),
    ['lost', 'ok'],
  );
  await again.begin();
  await h.clock.advance(100);
  assert.deepEqual(
    view().parts.map((p) => [p.reach, p.since]),
    [
      ['lost', told],
      ['ok', h.part(2)?.since],
    ],
  );
  assert.doesNotMatch(view().line, /is locked/);
  await h.clock.advance(5_000);
  assert.deepEqual([view().parts[1]?.reach, view().line], ['lost', 'Reconnecting to the house']);
  await again.end();
});

test('house.certain: a bot reads no old word as one of now either', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, door));
  h.host.isBroken = true;
  h.host.dies();
  await h.clock.advance(1);
  const { json } = await h.calls('read', {});
  const [part] = json['parts'] as { reach: string; isOld?: true }[];
  assert.deepEqual([part?.reach, part?.isOld], ['lost', true]);
  const said = await h.calls('explain', { part: prt(1) });
  assert.equal(jsonOf(said.result)['reach'], 'lost');
});

test('house.certain: a lock that says it does not know how it is, is not known', async (t) => {
  const thing = (kind: string, cluster: string, state: object) => ({
    ...{
      kind,
      endpoints: [{ number: 1, types: [], state: (c: string) => (c === cluster ? state : undefined) }],
    },
  });
  const said = (kind: string, cluster: string, state: object) => toldBy(thing(kind, cluster, state) as never);
  assert.deepEqual(said('lock', 'doorLock', { lockState: 1 }), { lock: 'locked' });
  assert.deepEqual(said('lock', 'doorLock', { lockState: null }), { lock: null });
  assert.deepEqual(said('lock', 'doorLock', { lockState: 9 }), { lock: null });
  assert.deepEqual(said('garage', 'closureControl', { overallCurrentState: null }), { cover: null });
  assert.deepEqual(said('gate', 'windowCovering', { currentPositionLiftPercent100ths: null }), {
    cover: null,
  });
  // Nobody goes to bed on a blind.
  assert.deepEqual(said('blind', 'windowCovering', { currentPositionLiftPercent100ths: null }), {});

  const h = await fakeHouse(t, {
    named: true,
    has: (d) => d.has(1, { ...door, told: { lock: 'locked', sensor: { battery: 80 } } }),
  });
  h.driver.tells(1, 'lock', null);
  await h.clock.advance(1);
  const since = h.clock.now() - 1;
  const notKnown = ['unconfirmed', since, ['sensor']];
  const is = () => [h.part(1)?.reach, h.part(1)?.since, h.part(1)?.state.map((s) => s.ability)];
  assert.deepEqual(is(), notKnown);
  assert.deepEqual(h.live.last.get(prt(1))?.parts[0]?.reach, 'unconfirmed');
  assert.equal(h.view().line, 'The front door does not say how it is. Check it.');
  // The same again changes nothing, and neither does another word of it or a restart of the program.
  await h.clock.advance(60_000);
  h.driver.tells(1, 'lock', null);
  h.driver.tells(1, 'sensor', { battery: 79 });
  await h.clock.advance(1);
  assert.deepEqual(is(), notKnown);
  h.host.dies();
  await h.clock.advance(5_000);
  assert.deepEqual(is(), notKnown);
  assert.equal(h.log_().filter((l) => l['value_to'] === 'null').length, 1, 'one line in the log');
  h.driver.tells(1, 'lock', 'locked');
  await h.clock.advance(1);
  assert.deepEqual([h.part(1)?.reach, h.view().line], ['ok', 'The front door is locked.']);
});

test('house.certain: a lock that never said how it is counts as not known, and is named', async (t) => {
  const h = await fakeHouse(t, {
    named: true,
    has: (d) => d.has(1, door).has(2, { ...door, name: 'Back door' }),
  });
  h.store.tx((x) => x.prepare('DELETE FROM house_state WHERE part_id = ?').run([prt(2)]));
  assert.equal(h.part(2)?.reach, 'unconfirmed');
  assert.equal(h.view().line, 'The back door does not say how it is. Check it.');
});

test('house.certain: what stands open is said before what is locked', async (t) => {
  const h = await fakeHouse(t, {
    named: true,
    has: (d) =>
      d
        .has(1, door)
        .has(2, garage(100))
        .has(3, { name: 'Cellar window', kind: 'sensor', told: { sensor: { contact: false } } }),
  });
  assert.equal(h.view().line, 'The garage door and Cellar window are open.');
  h.driver.tells(3, 'sensor', { contact: true });
  h.driver.tells(1, 'lock', 'unlocked');
  await h.clock.advance(1);
  assert.equal(h.view().line, 'The garage door is open. The front door is unlocked.');
  h.driver.tells(2, 'cover', { position: 0, moving: false });
  await h.clock.advance(1);
  assert.equal(h.view().line, 'The front door is unlocked.');
  h.driver.tells(1, 'lock', 'locked');
  await h.clock.advance(1);
  assert.equal(h.view().line, 'The front door is locked.');
});

test('house.certain: "not known" lasts while the server is away and when it is back', async (t) => {
  const h = await fakeHouse(t, { named: true, has: (d) => d.has(1, door).has(2, lamp) });
  h.driver.answers.set(prt(1), SENT);
  h.act(1, 'lock', 'locked');
  await h.clock.advance(30_100);
  const since = h.part(1)?.since;
  h.host.moves('cafe');
  await h.clock.advance(1_000);
  assert.deepEqual([h.part(1)?.reach, h.part(2)?.reach], ['unconfirmed', 'away']);
  h.host.moves('home');
  await h.clock.advance(5_000);
  assert.deepEqual([h.part(1)?.reach, h.part(1)?.since, h.part(2)?.reach], ['unconfirmed', since, 'ok']);
  h.driver.tells(1, 'lock', 'locked');
  await h.clock.advance(1);
  assert.equal(h.part(1)?.reach, 'ok');
});

test('house.certain: a door that nobody knows about stands alone in the line', async (t) => {
  const h = await fakeHouse(t, {
    named: true,
    has: (d) =>
      d
        .has(1, door)
        .has(2, { name: 'Desk lamp', kind: 'light', told: { power: 'on' } })
        .has(3, { name: 'Heating', kind: 'thermostat', told: { target: 210, sensor: { temperature: 215 } } }),
  });
  h.driver.tells(1, 'lock', null);
  await h.clock.advance(1);
  assert.equal(h.view().line, 'The front door does not say how it is. Check it.');
  h.driver.isNow(2, 'no_answer');
  await h.clock.advance(1);
  assert.equal(h.view().line, 'The front door does not say how it is. Check it.');
});
