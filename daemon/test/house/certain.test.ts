import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { toldBy } from '../../src/house/local/matter/map.ts';
import { sentence } from '../../src/house/sentence.ts';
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

test('house.certain: a sensor that sleeps through a start is waited for, and its window is not called shut', async (t) => {
  const contact = (name: string, sensor: JsonObject): FakePart => ({
    name,
    kind: 'sensor',
    told: { sensor },
  });
  const h = await fakeHouse(t, {
    named: true,
    has: (d) => d.has(1, contact('Window', { contact: true })).has(2, contact('Hall', { temperature: 210 })),
  });
  const reaches = () => h.view().parts.map((p) => p.reach);
  const told = h.part(1)?.state[0]?.at;
  await h.clock.advance(3_600_000);
  h.driver.awaited.add(1).add(2);
  h.host.dies();
  await h.clock.advance(61_000);
  // What somebody goes to bed on is as it was then. A temperature of an hour ago is what a sleeping sensor always has.
  assert.deepEqual(reaches(), ['lost', 'sleeping']);
  assert.equal(h.part(1)?.since, told);
  assert.doesNotMatch(h.view().line, /answer|closed|locked/);
  h.live.last.clear();
  h.driver.tells(1, 'sensor', { contact: true });
  await h.clock.advance(1);
  assert.deepEqual(reaches(), ['ok', 'sleeping']);
  // It sleeps again, and this time it has said something since the start.
  h.driver.isNow(1, 'sleeping');
  await h.clock.advance(1);
  assert.deepEqual(reaches(), ['sleeping', 'sleeping']);
  // The end of the wait is told also to who looks at the page.
  h.live.last.clear();
  h.driver.isNow(2, 'no_answer');
  await h.clock.advance(1);
  assert.deepEqual(reaches(), ['sleeping', 'no_answer']);
  assert.ok(h.live.last.size > 0);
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
  assert.deepEqual(said('blind', 'windowCovering', { currentPositionLiftPercent100ths: null }), {
    cover: null,
  });
  assert.deepEqual(said('valve', 'valveConfigurationAndControl', { currentState: null }), { power: null });
  assert.deepEqual(said('light', 'levelControl', { currentLevel: null }), { level: null });
  assert.deepEqual(said('vacuum', 'rvcOperationalState', { operationalState: 99 }), { vacuum: null });
  assert.deepEqual(said('sensor', 'temperatureMeasurement', { measuredValue: null }), { sensor: null });
  // What this model has no form for is as little known as what the thing does not know.
  assert.deepEqual(said('sensor', 'temperatureMeasurement', { measuredValue: 99_000 }), { sensor: null });
  // A lamp is in a colour or in a white, and the one that it is not in is nothing that it does not know.
  const white = { featureMap: { hueSaturation: true, colorTemperature: true }, colorTemperatureMireds: 250 };
  assert.deepEqual(said('light', 'colorControl', { ...white, colorMode: 2 }), { white: 4000 });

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
  // The door has said nothing since the program is back.
  h.driver.awaited.add(1);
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

/** What each kind of thing said, and what it is called by. */
const THINGS = [
  { name: 'Front door', kind: 'lock', told: { lock: 'locked', sensor: { battery: 80 } } },
  { name: 'Garage door', kind: 'garage', told: { cover: { position: 0, moving: false } } },
  { name: 'Gate', kind: 'gate', told: { cover: { position: 0, moving: false } } },
  { name: 'Water', kind: 'valve', told: { power: 'off' } },
  { name: 'Blind', kind: 'blind', told: { cover: { position: 0, moving: false } } },
  { name: 'Big lamp', kind: 'light', told: { power: 'off', level: 40 } },
  { name: 'Kettle', kind: 'plug', told: { power: 'off', energy: { watts: 0 } } },
  { name: 'Robot', kind: 'vacuum', told: { vacuum: 'docked' } },
  { name: 'Speaker', kind: 'speaker', told: { media: { play: 'paused' } } },
  { name: 'Alarm', kind: 'alarm', told: { mode: 'armed' } },
  { name: 'Cellar window', kind: 'sensor', told: { sensor: { contact: true } } },
] as const;

test('house.certain: "I do not know" takes away the old state of every kind of thing', async (t) => {
  for (const thing of THINGS)
    await t.test(thing.kind, async (own) => {
      const h = await fakeHouse(own, { named: true, has: (d) => d.has(1, thing).has(2, { ...door }) });
      const [ability] = Object.keys(thing.told) as (keyof FakePart['told'])[];
      assert.ok(ability !== undefined);
      assert.equal(h.part(1)?.reach, 'ok');
      await h.clock.advance(60_000);
      h.driver.tells(1, ability, null);
      await h.clock.advance(1);
      const part = h.part(1);
      assert.deepEqual([part?.reach, part?.since], ['unconfirmed', h.clock.now() - 1]);
      assert.equal(
        part?.state.some((s) => s.ability === ability),
        false,
        'its old word is gone',
      );
      assert.ok(h.view().line.toLowerCase().includes(`${thing.name.toLowerCase()} does not say how it is.`));
      assert.doesNotMatch(h.view().line, /Nothing is on/);
      // "Locked" waits for what may stand open, and not for a lamp.
      const isEntry = ['lock', 'garage', 'gate', 'sensor'].includes(thing.kind);
      assert.equal(/is locked/.test(h.view().line), !isEntry, h.view().line);
      h.driver.tells(1, ability, Object.values(thing.told as FakePart['told'])[0] ?? null);
      await h.clock.advance(1);
      assert.equal(h.part(1)?.reach, 'ok');
    });
});

test('house.certain: one reading that a thing does not know leaves the others', async (t) => {
  const h = await fakeHouse(t, {
    named: true,
    has: (d) =>
      d
        .has(1, { name: 'Big lamp', kind: 'light', told: { power: 'on', level: 40 } })
        .has(2, { name: 'Kettle', kind: 'plug', told: { power: 'on', energy: { watts: 900 } } }),
  });
  h.driver.tells(1, 'level', null);
  h.driver.tells(2, 'energy', null);
  await h.clock.advance(1);
  const is = (n: number) => [h.part(n)?.reach, h.part(n)?.state.map((s) => s.ability)];
  assert.deepEqual(
    [is(1), is(2)],
    [
      ['ok', ['power']],
      ['ok', ['power']],
    ],
  );
});

test('house.certain: "Undo" sets nothing back to what was not known', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Big lamp', kind: 'light', told: { power: 'on', level: 40 } }),
  });
  h.driver.answers.set(prt(1), () => new Promise(() => undefined));
  h.act(1, 'level', 80);
  await h.clock.advance(10);
  h.driver.tells(1, 'level', null);
  await h.clock.advance(10);
  const { before } = h.act(1, 'level', 60);
  assert.deepEqual(
    before.map((b) => [b.ability, b.value]),
    [['power', 'on']],
  );
});

test('house.certain: nothing is said to be on or off beside a lamp that has never said a word', async (t) => {
  const h = await fakeHouse(t, {
    named: true,
    has: (d) =>
      d
        .has(1, { name: 'Lamp', kind: 'light', told: { power: 'off' } })
        .has(2, { name: 'Other lamp', kind: 'light', told: { power: 'off' } }),
  });
  assert.equal(h.view().line, 'Nothing is on.');
  h.store.tx((x) => x.prepare('DELETE FROM house_state WHERE part_id = ?').run([prt(2)]));
  assert.equal(h.view().line, 'Other lamp does not say how it is.');
  h.driver.tells(1, 'power', 'on');
  await h.clock.advance(1);
  assert.equal(h.view().line, '1 thing is on. Other lamp does not say how it is.');
});

test('house.certain: "locked" is said for the word of the lock, and for nothing else', () => {
  const part = (word: string, o: object = {}) => ({
    ...{ name: 'Front door', nameBy: 'owner', kind: 'lock', abilities: ['lock'], reach: 'ok' },
    state: [{ ability: 'lock', value: word, at: 0, source: 'told' }],
    ...o,
  });
  const said = (...parts: object[]) => sentence(parts as never);
  assert.match(said(part('locked')), /is locked\.$/);
  assert.doesNotMatch(said(part('unlatched')), /is locked/);
  assert.doesNotMatch(said(part('locked', { state: [] })), /is locked/);
  assert.doesNotMatch(said(part('locked'), part('unlatched', { name: 'Back door' })), /locked/);
});

test('house.certain: from one home to the other no door is of now, before the program is back', async (t) => {
  const h = await fakeHouse(t, { named: true, has: (d) => d.has(1, door).has(2, lamp) });
  h.store.tx((x) => h.house.confirm(x, 'office'));
  // A new home settles the keeper once more by itself. That is over first, or it would stop the program for the move.
  await h.clock.advance(1);
  await h.house.keeper.settle();
  // What the page of who looks at it says at each word that it gets.
  const seen: (string | undefined)[] = [];
  h.live.told = () => void seen.push(h.part(1)?.reach);
  h.host.isBroken = true;
  h.host.moves('office');
  // Nobody waits for a second: who looks at it hears it in the same moment.
  await h.house.keeper.settle();
  await h.clock.advance(1);
  // What the program of the old network says counts for nothing from the first word of the move on.
  assert.ok(seen.length > 0 && seen.every((x) => x === 'lost'), seen.join());
  assert.deepEqual([h.part(1)?.reach, h.part(2)?.reach], ['lost', 'ok']);
  assert.doesNotMatch(h.view().line, /is locked/);
});

test('house.certain: a way in, an alarm or a contact that cannot tell by itself is not taken in (R-537, point 9)', async (t) => {
  for (const thing of THINGS)
    await t.test(thing.kind, async (own) => {
      const h = await fakeHouse(own, { has: (d) => d.has(2, lamp) });
      h.driver.has(1, { ...thing, tells: false });
      h.host.dies();
      await h.clock.advance(2_000);
      await h.house.keeper.settle();
      const isRefused = ['lock', 'garage', 'gate', 'alarm', 'sensor'].includes(thing.kind);
      assert.equal(h.part(1) === undefined, isRefused);
      assert.equal(
        h.log.said.some((l) => /cannot tell/.test(l)),
        isRefused,
      );
    });
});
