import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ColorTemperatureLightDevice } from '@matter/node/devices/color-temperature-light';
import { OccupancySensingServer } from '@matter/node/behaviors/occupancy-sensing';
import { DoorbellDevice } from '@matter/node/devices/doorbell';
import { OccupancySensorDevice } from '@matter/node/devices/occupancy-sensor';
import { SnapshotCameraDevice, SnapshotCameraRequirements } from '@matter/node/devices/snapshot-camera';
import { DoorLockDevice } from '@matter/node/devices/door-lock';
import { OnOffPlugInUnitDevice } from '@matter/node/devices/on-off-plug-in-unit';
import { TemperatureSensorDevice } from '@matter/node/devices/temperature-sensor';
import type { PartId } from '@xinu/proto';
import type { Paired } from '@xinu/proto/house';
import { type Thing, type View, askOf, describePart, thingsOf } from '../../src/house/local/matter/map.ts';
import { until } from '../support/scripted-client.ts';
import { prt } from './support/fake-house.ts';
import { type Running, runningHouse } from './support/program.ts';

const first = (p: Paired): PartId => p.devices[0]?.parts[0]?.id as PartId;
const act = (
  r: Running,
  part: PartId,
  ability: 'power' | 'level' | 'white' | 'lock',
  value: string | number,
  deadlineMs = 3_000,
) => r.ask('act', { part, ability, value, deadlineMs });
/** For a test that is about what is told and not about how fast: a busy computer takes seconds for one of many acts. */
const UNHURRIED_MS = 30_000;
const fault = (why: string) => (e: unknown) => (e as { why?: string }).why === why;

test('house.matter.conformance: a lamp is added, told, set, read and removed', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Desk lamp');
  const paired = await r.ask('pair', { proof: { code: lamp.code } });
  const part = first(paired);
  assert.equal(paired.link.kind, 'fabric');
  assert.equal(paired.unknownMaker, true, 'no list of makers is here');
  assert.equal((await r.ask('describe', {})).paired[0]?.unknownMaker, undefined, 'said once');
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

  // "Undo" of a lamp that was off: it takes its old brightness and stays dark.
  const quiet = { part, ability: 'level', value: 10, deadlineMs: 3_000, quiet: true } as const;
  assert.equal((await r.ask('act', quiet)).result, 'confirmed');
  assert.deepEqual([lamp.is('levelControl')['currentLevel'], lamp.is('onOff')['onOff']], [25, false]);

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
  // A lock is locked on its own word, and opened only with the owner's signature.
  assert.notEqual((await act(r, first(l), 'lock', 'locked')).result, 'refused');
  await r.event('state', (e) => e.state.ability === 'lock' && e.state.value === 'locked');
  assert.equal((await act(r, first(l), 'lock', 'unlocked')).result, 'refused');
  assert.equal(lock.is('doorLock')['lockState'], 1);
});

test('house.matter.map: a door that cannot say what is in its way is shown and not moved, and a valve opens and closes (R-476)', () => {
  const view = (type: number, clusters: Record<string, Record<string, unknown>>): View => ({
    ...{ number: 1, types: [type] },
    state: (cluster) => clusters[cluster],
  });
  const thing = (v: View) => thingsOf([v])[0] as Thing;
  const door = thing(
    view(0x0230, { closureControl: { overallCurrentState: { position: 1 }, mainState: 0 } }),
  );
  assert.equal(door.kind, 'garage');
  const part = describePart(door, prt(1), { name: 'Garage' }, null);
  assert.deepEqual([part.abilities, part.limits], [['cover'], { tellsOnly: ['cover'] }]);
  for (const value of [0, 100, 'stop']) assert.equal(askOf(door, 'cover', value), null);
  // One that is told where to go, and says what is wrong with it, is opened and closed.
  const garage = (mainState: number, wrong: number[]): Thing =>
    thing(
      view(0x0230, {
        closureControl: {
          ...{ featureMap: { positioning: true }, currentErrorList: wrong, mainState },
          overallCurrentState: { position: 1 },
        },
      }),
    );
  assert.equal(describePart(garage(0, []), prt(1), { name: 'Garage' }, null).limits, undefined);
  const moves = (position: number) => ({
    ...{ endpoint: 1, cluster: 'closureControl', command: 'moveTo', args: { position } },
  });
  assert.deepEqual(
    [0, 100].map((v) => askOf(garage(0, []), 'cover', v)),
    [moves(0), moves(1)],
  );
  assert.equal(askOf(garage(0, []), 'cover', 50), null, 'never half open');
  for (const [state, wrong] of [
    [1, []],
    [4, []],
    [0, [1]],
  ] as const)
    assert.equal(askOf(garage(state, [...wrong]), 'cover', 100), null, `${state} ${wrong.join()}`);
  const blind = thing(view(0x0202, { windowCovering: { currentPositionLiftPercent100ths: 0 } }));
  assert.equal(describePart(blind, prt(2), { name: 'Blind' }, null).limits, undefined);
  const valve = thing(view(0x0042, { valveConfigurationAndControl: { currentState: 1 } }));
  assert.deepEqual(askOf(valve, 'power', 'on'), {
    ...{ endpoint: 1, cluster: 'valveConfigurationAndControl', command: 'open', args: {} },
  });
  assert.deepEqual(askOf(valve, 'power', 'off'), {
    ...{ endpoint: 1, cluster: 'valveConfigurationAndControl', command: 'close' },
  });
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

test('house.matter.conformance: a camera and a doorbell are what their sensors tell, and no picture is asked for (ST-312)', async (t) => {
  const r = await runningHouse(t);
  let pictures = 0;
  const picture = 'picture-'.repeat(20);
  class Snapshots extends SnapshotCameraRequirements.CameraAvStreamManagementServer {
    override captureSnapshot(): never {
      pictures += 1;
      return { data: Buffer.from(picture), imageCodec: 0, resolution: { width: 64, height: 64 } } as never;
    }
    override snapshotStreamAllocate(): never {
      pictures += 1;
      return { snapshotStreamId: 1 } as never;
    }
    override snapshotStreamDeallocate(): void {}
    override setStreamPriorities(): void {}
  }
  const camera = await r.house.device('Porch camera');
  await camera.add(SnapshotCameraDevice.with(Snapshots), 'main', {
    cameraAvStreamManagement: {
      ...{ maxContentBufferSize: 1_000_000, maxNetworkBandwidth: 1_000_000 },
      ...{ supportedStreamUsages: [3], streamUsagePriorities: [3], allocatedSnapshotStreams: [] },
      snapshotCapabilities: [
        {
          ...{ resolution: { width: 64, height: 64 }, maxFrameRate: 1, imageCodec: 0 },
          requiresEncodedPixels: false,
        },
      ],
    },
  });
  await camera.add(OccupancySensorDevice.with(OccupancySensingServer.with('PassiveInfrared')), 'eye', {
    occupancySensing: { occupancy: { occupied: true } },
  });
  await camera.node.start();
  const bell = await r.house.device('Doorbell');
  await bell.add(DoorbellDevice, 'main', { switch: { numberOfPositions: 2, currentPosition: 0 } });
  await bell.node.start();

  const [c, b] = [
    await r.ask('pair', { proof: { code: camera.code } }),
    await r.ask('pair', { proof: { code: bell.code } }),
  ];
  const parts = [c, b].flatMap((p) => p.devices.flatMap((d) => d.parts));
  assert.deepEqual(
    parts.map((p) => [p.kind, ...p.abilities]),
    [['camera'], ['sensor', 'sensor'], ['switch', 'sensor']],
  );
  await r.event(
    'state',
    (e) => e.state.part === parts[1]?.id && JSON.stringify(e.state.value) === '{"motion":true}',
  );
  // What is pressed before the program listens is of before, and is told by nobody. So it is pressed until somebody comes.
  const press = setInterval(() => {
    const { currentPosition } = bell.is('switch');
    void bell.set('switch', { currentPosition: currentPosition === 0 ? 1 : 0 });
  }, 300);
  t.after(() => clearInterval(press));
  const rung = await r.event('state', (e) => e.state.part === parts[2]?.id);
  clearInterval(press);
  assert.deepEqual(rung.state.value, { press: 'single' });

  // Whatever is asked of it, it is never asked for a picture.
  assert.equal(
    (await r.ask('act', { part: first(c), ability: 'camera', value: 'present', deadlineMs: 3_000 })).result,
    'refused',
  );
  await r.ask('read', { part: first(c) });
  await r.restart();
  assert.equal(pictures, 0);
  assert.equal(JSON.stringify(r.events).includes('picture-'), false);
});

test('house.matter.conformance: quick taps on slow lamps are not taken back by a late word of the tap before', async (t) => {
  const r = await runningHouse(t);
  const lamps = await Promise.all(Array.from({ length: 8 }, (_, i) => r.house.lamp(`Slow lamp ${i}`)));
  assert.equal(new Set(lamps.map((l) => l.square)).size, 8, 'each has a code of its own');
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
    assert.equal((await act(r, part, 'power', value, UNHURRIED_MS)).result, 'confirmed');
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

test('house.matter.conformance: after a crash it says nothing of a device until it knows it whole again', async (t) => {
  const r = await runningHouse(t);
  const file = join(r.dir, 'matter.json');
  const lamp = await r.house.lamp('Lamp');
  const bridge = await r.house.bridge('Bridge', 6, ['Hall']);
  const [one, many] = [
    await r.ask('pair', { proof: { code: lamp.code } }),
    await r.ask('pair', { proof: { code: bridge.code } }),
  ];
  // What a crash can leave: the devices, and nothing of what they are.
  const lose = (): void => {
    type Contexts = Record<string, unknown>;
    const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Contexts>;
    for (const contexts of Object.values(all))
      for (const name of Object.keys(contexts))
        if (/^nodes\.[^.]+\.endpoints\.\d+\.\d+$/.test(name)) Reflect.deleteProperty(contexts, name);
    writeFileSync(file, JSON.stringify(all));
  };
  await r.restart(lose);
  await r.event('paired', (e) => e.paired.link.kind === 'bridge');
  await r.event('paired', (e) => e.paired.link.kind === 'fabric');
  const { paired } = await r.ask('describe', {});
  const ids = (all: Paired[]) => all.flatMap((p) => p.devices.flatMap((d) => d.parts.map((x) => x.id)));
  assert.deepEqual(new Set(ids(paired)), new Set(ids([one, many])));
  for (const e of r.events)
    if (e.event === 'paired')
      assert.equal(ids([e.paired]).length, e.paired.link.kind === 'bridge' ? 6 : 1, 'never the half of it');
  assert.equal((await act(r, first(one), 'power', 'on')).result, 'confirmed');

  // One that never speaks again can be left all the same, and so our key for it goes.
  await r.restart(() => {
    lose();
    lamp.manners.isOff = true;
  });
  assert.equal(
    (await r.ask('describe', {})).paired.some((p) => p.link.kind === 'fabric'),
    false,
  );
  assert.deepEqual(await r.ask('unpair', { ref: one.devices[0]?.id ?? '' }), { answered: false });
  await assert.rejects(r.ask('unpair', { ref: one.devices[0]?.id ?? '' }), fault('not_known'));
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

test('house.matter.conformance: what a bridge cannot reach is not asked with success, and its memory is told by nobody (R-537, point 8)', async (t) => {
  const r = await runningHouse(t);
  const bridge = await r.house.bridge('Bridge', 1);
  await r.house.addLock(bridge, 'Front door');
  const { devices } = await r.ask('pair', { proof: { code: bridge.code } });
  const of = (kind: string) => {
    const device = devices.find((d) => d.parts[0]?.kind === kind);
    assert.ok(device?.parts[0] !== undefined);
    return { device: device.id, part: device.parts[0].id };
  };
  const [door, lamp] = [of('lock'), of('light')];
  assert.equal((await act(r, door.part, 'lock', 'locked')).result, 'confirmed', 'the bridge says yes');
  for (const [child, { device }] of [['doorChild', door] as const, ['child1', lamp] as const]) {
    const at = Date.now();
    await bridge.set('bridgedDeviceBasicInformation', { reachable: false }, child);
    const { reach } = await r.event(
      'reach',
      (e) => e.reach.device === device && e.reach.state === 'no_answer',
    );
    assert.ok(reach.since >= at, 'it is silent since then, and not since the bridge was added');
  }
  const from = r.events.length;
  // The bridge takes both, and what it stores is as they were asked to be.
  assert.equal((await act(r, door.part, 'lock', 'locked')).result, 'no_answer');
  assert.equal((await act(r, lamp.part, 'power', 'on')).result, 'no_answer');
  assert.equal(bridge.is('onOff', 'lamp1')['onOff'], true);
  for (const { part } of [door, lamp]) await assert.rejects(r.ask('read', { part }), fault('no_answer'));
  // Another word of its memory comes by itself.
  await bridge.set('doorLock', { lockState: 2 }, 'door');
  await bridge.set('onOff', { onOff: false }, 'lamp1');
  // Behind it the next device is well, and what comes after these words is that it can be reached.
  await bridge.set('bridgedDeviceBasicInformation', { reachable: true }, 'doorChild');
  const isBack = (e: { reach: { device: string; state: string } }) =>
    e.reach.device === door.device && e.reach.state === 'ok';
  await until(() => r.events.slice(from).some((e) => e.event === 'reach' && isBack(e)), 'the door is back');
  await until(() => r.events.slice(from).some((e) => e.event === 'state'), 'and says how it is');
  const said = r.events.slice(from).flatMap((e) => (e.event === 'state' ? [e.state] : []));
  assert.ok(said.length > 0);
  for (const { part, value } of said)
    assert.deepEqual(
      [part, value],
      [door.part, 'unlocked'],
      'nothing of its memory, and nothing of the lamp',
    );
});

test('house.matter.conformance: a valve that does not know how it is says so', async (t) => {
  const r = await runningHouse(t);
  const valve = await r.house.valve('Water');
  const part = first(await r.ask('pair', { proof: { code: valve.code } }));
  await r.event('state', (e) => e.state.part === part && e.state.value === 'off');
  await valve.set('valveConfigurationAndControl', { currentState: null });
  await r.event('state', (e) => e.state.part === part && e.state.value === null);
});
