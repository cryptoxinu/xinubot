import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Paired, Reach, State } from '@xinu/proto/house';
import { InteractionServer } from '@matter/node';
import { OnOffServer } from '@matter/node/behaviors/on-off';
import { OnOffPlugInUnitDevice } from '@matter/node/devices/on-off-plug-in-unit';
import { FABRIC, type FakeDriver, type FakePart, dev, fakeHouse, prt } from './support/fake-house.ts';
import { type Running, runningHouse } from './support/program.ts';

// R-634: a value is of now only when that part itself has said it to somebody who listens, or was read just now.

const sensor = (name: string, told: JsonObject): FakePart => ({
  name,
  kind: 'sensor',
  told: { sensor: told },
});
const light = (name: string): FakePart => ({ name, kind: 'light', told: { power: 'off' } });
const old = (n: number, ability: State['ability'], value: State['value'], at: number): State => ({
  ...{ part: prt(n), ability, value, at, source: 'told', isOld: true },
});

test('house.fresh: what the program kept from before replaces nothing newer, makes no history and fills only what is missing', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, sensor('Window', { contact: true })).has(2, sensor('Hall', { temperature: 210 })),
  });
  const kept = h.clock.now();
  await h.clock.advance(60_000);
  h.driver.tells(1, 'sensor', { contact: false });
  await h.clock.advance(1);
  const [before, log] = [h.part(1)?.state[0], h.log_().length];
  assert.deepEqual(before?.value, { contact: false });
  // The program was killed before it wrote that down, and its file has the word before it.
  h.store.tx((x) => x.prepare('DELETE FROM house_state WHERE part_id = ?').run([prt(2)]));
  h.driver.stored.set(prt(1), [old(1, 'sensor', { contact: true }, kept)]);
  h.driver.stored.set(prt(2), [old(2, 'sensor', { temperature: 190 }, kept)]);
  h.driver.awaited.add(1).add(2);
  h.host.dies();
  await h.clock.advance(61_000);
  assert.deepEqual(h.part(1)?.state[0], before);
  assert.equal(h.log_().length, log, 'nothing has turned');
  const filled = h.part(2)?.state[0];
  assert.deepEqual([filled?.value, filled?.at], [{ temperature: 190 }, kept], 'with its own time');
});

test('house.fresh: an old word settles no act, also when another device is added meanwhile', async (t) => {
  const h = await fakeHouse(t, { has: (d) => d.has(1, light('Lamp')) });
  h.driver.answers.set(prt(1), () => new Promise(() => undefined));
  h.act(1, 'power', 'on');
  await h.clock.advance(10);
  h.driver.stored.set(prt(1), [old(1, 'power', 'on', h.clock.now() - 5_000)]);
  h.driver.codes.set('111', () => {
    h.driver.has(2, light('Other'));
    const all = h.driver.of(FABRIC);
    assert.ok(all !== undefined);
    return { ...all, devices: all.devices.filter((d) => d.id === dev(2)) };
  });
  assert.equal((await h.house.pair({ code: '111' })).state, 'added');
  // The rows of the lamp are the first word that it ever said, and the act.
  const result = () =>
    h.log_().find((l) => l['part_id'] === prt(1) && l['cause'] === 'you:dev_1')?.['result'];
  assert.equal(result(), 'sent', 'it is still waited for');
  assert.equal(h.part(1)?.state[0]?.source, 'assumed');
  await h.clock.advance(3_100);
  assert.equal(result(), 'no_answer');
  assert.equal(h.part(1)?.state[0]?.value, 'off');
});

test('house.fresh: smoke and gas are watched like a window, and wait for their own word after a start', async (t) => {
  const h = await fakeHouse(t, {
    named: true,
    has: (d: FakeDriver) =>
      d
        .has(1, sensor('Smoke', { smoke: false }))
        .has(2, sensor('Gas', { gas: false }))
        .has(3, sensor('Window', { contact: true }))
        .has(4, sensor('Hall', { temperature: 210 })),
  });
  h.driver.awaited.add(1).add(2).add(3).add(4);
  h.host.dies();
  await h.clock.advance(61_000);
  const reaches = () => h.view().parts.map((p) => p.reach);
  assert.deepEqual(reaches(), ['lost', 'lost', 'lost', 'sleeping']);
  // It is waited for once more, and another part of it answers: neither is a word of the sensor.
  for (const n of [1, 2, 3]) h.driver.isNow(n, 'sleeping', { isAwaited: true });
  await h.clock.advance(1);
  assert.deepEqual(reaches(), ['lost', 'lost', 'lost', 'sleeping']);
  for (const n of [1, 2, 3]) h.driver.isNow(n, 'ok', { isAwaited: true });
  await h.clock.advance(1);
  assert.deepEqual(reaches(), ['lost', 'lost', 'lost', 'sleeping']);
  h.driver.tells(1, 'sensor', { smoke: false });
  await h.clock.advance(1);
  assert.deepEqual(reaches(), ['ok', 'lost', 'lost', 'sleeping']);
});

/** A bridge with a lamp and a lock behind it. */
async function bridged(r: Running) {
  const bridge = await r.house.bridge('Bridge', 1);
  await r.house.addLock(bridge, 'Front door');
  const paired: Paired = await r.ask('pair', { proof: { code: bridge.code } });
  const of = (kind: string) => {
    const device = paired.devices.find((d) => d.parts[0]?.kind === kind);
    assert.ok(device?.parts[0] !== undefined);
    return { device: device.id, part: device.parts[0].id };
  };
  return { bridge, door: of('lock'), light: of('light') };
}
const isOfNow = (r: Reach | undefined): boolean => r?.state === 'ok' && r.isAwaited !== true;

test('house.fresh: an act that fails is not confirmed by what the program had stored, and wakes nothing beside it', async (t) => {
  const r = await runningHouse(t);
  const { bridge, door, light } = await bridged(r);
  await r.restart(() => void (bridge.manners.isOff = true));
  const { result } = await r.ask('act', {
    part: light.part,
    ability: 'power',
    value: 'off',
    deadlineMs: 1_500,
  });
  assert.equal(result, 'no_answer');
  assert.deepEqual(
    r.events.filter((e) => e.event === 'state'),
    [],
    'nobody has said anything',
  );
  const { states, reach } = await r.ask('describe', {});
  assert.ok(states.length > 0 && states.every((s) => s.isOld === true));
  assert.equal(isOfNow(reach.find((x) => x.device === door.device)), false);
});

test('house.fresh: a lamp that does as it is told says nothing of the door behind the same bridge', async (t) => {
  const r = await runningHouse(t);
  const { door, light } = await bridged(r);
  // It takes orders, and will tell nobody what changes on it.
  await r.restart(() => {
    t.mock.method(InteractionServer.prototype, 'handleSubscribeRequest', () =>
      Promise.reject(new Error('no')),
    );
  });
  const act = { part: light.part, ability: 'power', value: 'on', deadlineMs: 10_000 } as const;
  assert.equal((await r.ask('act', act)).result, 'confirmed');
  await r.event('reach', (e) => e.reach.device === light.device && e.reach.state === 'ok');
  const { states, reach } = await r.ask('describe', {});
  assert.equal(isOfNow(reach.find((x) => x.device === door.device)), false);
  assert.ok(states.filter((s) => s.part === door.part).every((s) => s.isOld === true));
  assert.equal(
    r.events.some((e) => e.event === 'state' && e.state.part === door.part),
    false,
  );
  // Read just now, it is of now.
  const { states: read } = await r.ask('read', { part: door.part });
  assert.deepEqual([read[0]?.value, read[0]?.source, read[0]?.isOld], ['locked', 'read', undefined]);
});

test('house.fresh: a command that the device does not have is refused, and nothing is told as done', async (t) => {
  const r = await runningHouse(t);
  const plug = await r.house.device('Kettle');
  await plug.add(OnOffPlugInUnitDevice.with(OnOffServer.with('OffOnly')), 'main');
  await plug.node.start();
  const { devices } = await r.ask('pair', { proof: { code: plug.code } });
  const part = devices[0]?.parts[0]?.id ?? prt(0);
  const act = (value: 'on' | 'off') => r.ask('act', { part, ability: 'power', value, deadlineMs: 5_000 });
  assert.equal((await act('on')).result, 'refused');
  assert.equal(plug.is('onOff')['onOff'], false);
  assert.equal((await act('off')).result, 'confirmed');
});

test('house.fresh: what nobody waits for any more does not come after its opposite', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const { devices } = await r.ask('pair', { proof: { code: lamp.code } });
  const part = devices[0]?.parts[0]?.id ?? prt(0);
  const act = (value: 'on' | 'off', deadlineMs: number) =>
    r.ask('act', { part, ability: 'power', value, deadlineMs });
  // Every turn of it, for one that comes late and is taken back at once is a flash in the night.
  const seen: unknown[] = [];
  const turned = lamp.endpoint().eventsOf('onOff')['onOff$Changed'];
  turned?.on((value: unknown) => void seen.push(value));
  await lamp.set('onOff', { onOff: true });
  await lamp.set('onOff', { onOff: false });
  assert.deepEqual(seen.splice(0), [true, false], 'the test sees it');
  // The first one gets lost on its way, and the library would send it again and again.
  lamp.manners.isOff = true;
  assert.equal((await act('on', 200)).result, 'no_answer');
  lamp.manners.isOff = false;
  assert.equal((await act('off', 5_000)).result, 'confirmed');
  await new Promise((resolve) => setTimeout(resolve, 6_000));
  assert.deepEqual([seen, lamp.is('onOff')['onOff']], [[], false]);
});
