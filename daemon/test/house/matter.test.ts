import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ColorTemperatureLightDevice } from '@matter/node/devices/color-temperature-light';
import { DoorLockDevice } from '@matter/node/devices/door-lock';
import { OnOffPlugInUnitDevice } from '@matter/node/devices/on-off-plug-in-unit';
import { TemperatureSensorDevice } from '@matter/node/devices/temperature-sensor';
import type { PartId } from '@xinu/proto';
import type { Paired } from '@xinu/proto/house';
import { until } from '../support/scripted-client.ts';
import { type Running, runningHouse } from './support/program.ts';

const first = (p: Paired): PartId => p.devices[0]?.parts[0]?.id as PartId;
const act = (
  r: Running,
  part: PartId,
  ability: 'power' | 'level' | 'white' | 'lock',
  value: string | number,
) => r.ask('act', { part, ability, value, deadlineMs: 3_000 });
const fault = (why: string) => (e: unknown) => (e as { why?: string }).why === why;

test('house.matter.conformance: a lamp is added, told, set, read and removed', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Desk lamp');
  const paired = await r.ask('pair', { proof: { code: lamp.code } });
  const part = first(paired);
  assert.equal(paired.link.kind, 'fabric');
  assert.deepEqual(paired.devices[0]?.parts, [
    { id: part, name: 'Desk lamp', kind: 'light', abilities: ['power', 'level'], tells: true },
  ]);
  assert.equal((await r.event('state', (e) => e.state.ability === 'power')).state.value, 'off');

  assert.equal((await act(r, part, 'power', 'on')).result, 'confirmed');
  assert.equal(lamp.is('onOff')['onOff'], true);
  assert.equal((await act(r, part, 'level', 30)).result, 'confirmed');
  assert.equal(lamp.is('levelControl')['currentLevel'], 76);
  await r.event('state', (e) => e.state.ability === 'level' && e.state.value === 30);

  // The wall switch: the device tells it, and nobody asked.
  await r.event('state', (e) => e.state.value === 'on' || e.state.value === 30);
  const { states } = await r.ask('read', { part });
  assert.equal(states.find((s) => s.ability === 'power')?.value, 'on');
  await lamp.set('onOff', { onOff: false });
  await r.event('state', (e) => e.state.value === 'off' && e.state.at > (states[0]?.at ?? 0));

  assert.deepEqual(await r.ask('unpair', { ref: paired.devices[0]?.id ?? '' }), { answered: true });
  assert.equal(lamp.controllers, 0);
  assert.deepEqual((await r.ask('describe', {})).paired, []);
  await assert.rejects(act(r, part, 'power', 'on'), fault('not_known'));
});

test('house.matter.conformance: each kind of thing, and what is dropped', async (t) => {
  const r = await runningHouse(t);
  const white = await r.house.device('Ceiling');
  await white.add(ColorTemperatureLightDevice, 'main', {
    colorControl: {
      ...{ colorMode: 2, enhancedColorMode: 2, colorTemperatureMireds: 370 },
      ...{
        colorTempPhysicalMinMireds: 153,
        colorTempPhysicalMaxMireds: 500,
        coupleColorTempToLevelMinMireds: 153,
      },
      startUpColorTemperatureMireds: null,
    },
  });
  await white.node.start();
  const plug = await r.house.device('Kettle');
  await plug.add(OnOffPlugInUnitDevice, 'main');
  await plug.node.start();
  const lock = await r.house.device('Front door');
  await lock.add(DoorLockDevice, 'main', {
    doorLock: { lockState: 2, lockType: 0, actuatorEnabled: true, operatingMode: 0 },
  });
  await lock.node.start();
  const sensor = await r.house.device('Weather');
  await sensor.add(TemperatureSensorDevice, 'main', { temperatureMeasurement: { measuredValue: 2_153 } });
  await sensor.node.start();

  const [w, p, l, s] = [
    await r.ask('pair', { proof: { code: white.code } }),
    await r.ask('pair', { proof: { code: plug.square } }),
    await r.ask('pair', { proof: { code: lock.code } }),
    await r.ask('pair', { proof: { code: sensor.code } }),
  ];
  const shape = (x: Paired) => x.devices[0]?.parts.map((q) => [q.kind, ...q.abilities]);
  assert.deepEqual(shape(w), [['light', 'power', 'level', 'white']]);
  assert.deepEqual(shape(p), [['plug', 'power']]);
  assert.deepEqual(shape(l), [['lock', 'lock']]);
  assert.deepEqual(shape(s), [['sensor', 'sensor']]);
  assert.equal(new Set([w, p, l, s].map((x) => x.link.id)).size, 1, 'one link for our fabric');
  await r.event('state', (e) => JSON.stringify(e.state.value) === '{"temperature":215}');

  assert.equal((await act(r, first(w), 'white', 4000)).result, 'confirmed');
  assert.equal(white.is('colorControl')['colorTemperatureMireds'], 250);
  // A lock is locked on its own word, and never opened.
  assert.notEqual((await act(r, first(l), 'lock', 'locked')).result, 'refused');
  await r.event('state', (e) => e.state.ability === 'lock' && e.state.value === 'locked');
  assert.equal((await act(r, first(l), 'lock', 'unlocked')).result, 'refused');
  assert.equal(lock.is('doorLock')['lockState'], 1);
});

test('house.matter.conformance: a bridge is one link, its children are the devices, and they come and go', async (t) => {
  const r = await runningHouse(t);
  const bridge = await r.house.bridge('Bridge', 12, ['Kitchen', 'Hall']);
  const paired = await r.ask('pair', { proof: { code: bridge.code } });
  assert.equal(paired.link.kind, 'bridge');
  assert.equal(paired.link.name, 'Bridge');
  assert.equal(paired.devices.length, 12);
  assert.deepEqual(new Set(paired.devices.map((d) => d.room)), new Set(['Kitchen', 'Hall']));
  assert.equal(paired.devices[4]?.parts[0]?.name, 'Lamp 5');

  await r.house.addChild(bridge, 13, 'Attic');
  const more = await r.event('paired', (e) => e.paired.devices.length === 13);
  assert.equal(more.paired.devices.find((d) => d.room === 'Attic')?.parts[0]?.name, 'Lamp 13');
  assert.deepEqual(more.paired.devices.slice(0, 12), paired.devices, 'the others keep their ids');

  await bridge.set('bridgedDeviceBasicInformation', { reachable: false }, 'child2');
  const lost = await r.event('reach', (e) => e.reach.state === 'no_answer');
  assert.equal(lost.reach.device, paired.devices[1]?.id);
  await bridge.endpoint('child1').close();
  await r.event('paired', (e) => e.paired.devices.length === 12);
});

test('house.matter.conformance: quick taps on slow lamps are not taken back by a late word of the tap before', async (t) => {
  const r = await runningHouse(t);
  const lamps = await Promise.all(Array.from({ length: 8 }, (_, i) => r.house.lamp(`Slow lamp ${i}`)));
  const parts: PartId[] = [];
  for (const lamp of lamps) parts.push(first(await r.ask('pair', { proof: { code: lamp.square } })));
  for (const part of parts) await r.event('state', (e) => e.state.part === part && e.state.value === 'off');
  for (const lamp of lamps) lamp.manners.delayMs = 100;
  const told = (part: PartId) =>
    r.events.flatMap((e) =>
      e.event === 'state' && e.state.part === part && e.state.ability === 'power' ? [e.state.value] : [],
    );
  const takenBack: string[] = [];
  const tap = async (part: PartId, value: 'on' | 'off', ms: number): Promise<void> => {
    assert.equal((await act(r, part, 'power', value)).result, 'confirmed');
    const before = told(part).length;
    // The time of a finger between two taps. In it a lamp can say what the tap before had made of it.
    await new Promise((resolve) => setTimeout(resolve, ms));
    for (const is of told(part).slice(before)) if (is !== value) takenBack.push(`${value}, then the other`);
  };
  await Promise.all(
    parts.map(async (part, n) => {
      for (let i = 0; i < 24; i++) await tap(part, i % 2 === 0 ? 'on' : 'off', 5 + ((i * 7 + n * 11) % 60));
    }),
  );
  assert.deepEqual(takenBack, []);
  // And another hand is still seen, also right after a tap.
  const [lamp, part] = [lamps[0], parts[0]];
  assert.ok(lamp !== undefined && part !== undefined);
  lamp.manners.delayMs = 0;
  assert.equal(lamp.is('onOff')['onOff'], false);
  const from = told(part).length;
  await lamp.set('onOff', { onOff: true });
  await until(() => told(part).slice(from).includes('on'), 'the switch on the wall');
});

test('house.matter.conformance: one that lies, one that is lost and found, and a restart', async (t) => {
  const r = await runningHouse(t);
  const liar = await r.house.lamp('Liar', { lies: true });
  const lamp = await r.house.lamp('Lamp');
  const [a, b] = [
    await r.ask('pair', { proof: { code: liar.code } }),
    await r.ask('pair', { proof: { code: lamp.code } }),
  ];
  assert.equal((await act(r, first(a), 'power', 'on')).result, 'confirmed', 'it says yes');
  const truth = await r.event('state', (e) => e.state.part === first(a) && e.state.source === 'read');
  assert.equal(truth.state.value, 'off', 'and it is asked what it is');

  lamp.manners.isOff = true;
  assert.equal((await act(r, first(b), 'power', 'on')).result, 'no_answer');
  await r.event('reach', (e) => e.reach.device === b.devices[0]?.id && e.reach.state === 'no_answer');
  lamp.manners.isOff = false;

  await r.restart();
  const { paired } = await r.ask('describe', {});
  assert.deepEqual(new Set(paired.flatMap((p) => p.devices.map((d) => d.id))).size, 2);
  assert.equal(liar.controllers + lamp.controllers, 2, 'nothing was added again');
  await r.event('reach', (e) => e.reach.device === b.devices[0]?.id && e.reach.state === 'ok');
  assert.equal((await act(r, first(b), 'power', 'on')).result, 'confirmed');
  assert.equal(lamp.is('onOff')['onOff'], true);
});

test('house.matter.conformance: the keys are with the helper, and nothing is asked on the internet', async (t) => {
  const { mock } = t;
  const out = mock.method(globalThis, 'fetch', () => Promise.reject(new Error('no')));
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  await r.ask('pair', { proof: { code: lamp.code } });
  await r.restart();
  assert.deepEqual([...r.secrets.held.keys()], ['house.fabric']);
  assert.equal(out.mock.callCount(), 0);
});
