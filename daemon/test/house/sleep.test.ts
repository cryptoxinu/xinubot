import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { InteractionServer } from '@matter/node';
import { PowerSourceServer } from '@matter/node/behaviors/power-source';
import { ContactSensorDevice } from '@matter/node/devices/contact-sensor';
import { OnOffLightDevice } from '@matter/node/devices/on-off-light';
import { TemperatureSensorDevice } from '@matter/node/devices/temperature-sensor';
import type { HouseReach } from '@xinu/proto';
import type { Paired } from '@xinu/proto/house';
import { systemClock } from '../../src/clock.ts';
import { UNHEARD_MS } from '../../src/house/local/matter/driver.ts';
import type { Clock } from '../../src/ports.ts';
import { runningHouse } from './support/program.ts';

const HOUR = 3_600_000;

test('house.matter.conformance: a sensor on a battery that is silent sleeps, and a lamp that is does not answer (rule 22)', async (t) => {
  // Twice its hour goes by in a second. All else has the time that it has.
  const clock: Clock = {
    now: () => systemClock.now(),
    elapsed: () => systemClock.elapsed(),
    setTimer: (ms, fn) => systemClock.setTimer(ms > HOUR ? 1_000 : ms, fn),
  };
  const r = await runningHouse(t, { clock });
  const sensor = await r.house.device('Weather', { tellsEveryS: 2 });
  const powerSource = {
    ...{ status: 1, order: 0, description: 'Battery', batPercentRemaining: 120 },
    ...{ batChargeLevel: 0, batReplacementNeeded: false, batReplaceability: 2 },
  };
  await sensor.add(TemperatureSensorDevice.with(PowerSourceServer.with('Battery')), 'main', {
    ...{ temperatureMeasurement: { measuredValue: 2_153 }, powerSource },
  });
  await sensor.node.start();
  // Two contacts on one battery, which the first of them tells.
  const windows = await r.house.device('Windows', { tellsEveryS: 2 });
  await windows.add(ContactSensorDevice.with(PowerSourceServer.with('Battery')), 'left', {
    ...{ booleanState: { stateValue: true }, powerSource },
  });
  await windows.add(ContactSensorDevice, 'right', { booleanState: { stateValue: true } });
  await windows.node.start();
  const lamp = await r.house.device('Lamp', { tellsEveryS: 2 });
  await lamp.add(OnOffLightDevice, 'main');
  await lamp.node.start();
  const paired = [
    await r.ask('pair', { proof: { code: sensor.code } }),
    await r.ask('pair', { proof: { code: lamp.code } }),
    await r.ask('pair', { proof: { code: windows.code } }),
  ];
  const [asleep, silent, both] = paired.map((p) => p.devices[0]?.id);
  await sensor.set('temperatureMeasurement', { measuredValue: 1_000 });
  await lamp.set('onOff', { onOff: true });
  await r.event('state', (e) => JSON.stringify(e.state.value) === '{"temperature":100,"battery":60}');
  await r.event('state', (e) => e.state.value === 'on');
  await windows.set('booleanState', { stateValue: false }, 'right');
  await r.event('state', (e) => JSON.stringify(e.state.value) === '{"contact":false}');

  sensor.manners.isOff = true;
  lamp.manners.isOff = true;
  windows.manners.isOff = true;
  // From the first event on: a busy machine can miss a report and take a device for silent before it is.
  const reaches = (device: Paired['devices'][number]['id'] | undefined): HouseReach[] =>
    r.events.flatMap((e) => (e.event === 'reach' && e.reach.device === device ? [e.reach.state] : []));
  const ends = (): (HouseReach[] | HouseReach | undefined)[] => [
    reaches(asleep).slice(-2),
    reaches(silent).at(-1),
    reaches(both).slice(-2),
  ];
  const wanted = [['sleeping', 'no_answer'], 'no_answer', ['sleeping', 'no_answer']];
  // The library gives a device its interval and the time of its repeats before it calls it gone.
  const end = performance.now() + 100_000;
  while (!isDeepStrictEqual(ends(), wanted) && performance.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(ends(), wanted);
  assert.equal(reaches(silent).includes('sleeping'), false, 'a lamp does not sleep');
});

test('house.matter.conformance: a lamp that falls silent before anything listens to it does not answer (rule 22)', async (t) => {
  const clock: Clock = {
    now: () => systemClock.now(),
    elapsed: () => systemClock.elapsed(),
    setTimer: (ms, fn) => systemClock.setTimer(ms === UNHEARD_MS ? 500 : ms, fn),
  };
  const r = await runningHouse(t, { clock });
  const lamp = await r.house.lamp('Lamp');
  // Its plug is pulled at the moment that the house asks to be told of its changes.
  const asked = t.mock.method(InteractionServer.prototype, 'handleSubscribeRequest', () => {
    lamp.manners.isOff = true;
    return Promise.resolve();
  });
  const paired = await r.ask('pair', { proof: { code: lamp.code } });
  await r.event('reach', (e) => e.reach.device === paired.devices[0]?.id && e.reach.state === 'no_answer');
  assert.ok(asked.mock.callCount() > 0);
});

test('house.matter.conformance: a sensor that sleeps through a restart is waited for and not called gone (rule 22)', async (t) => {
  const clock: Clock = {
    now: () => systemClock.now(),
    elapsed: () => systemClock.elapsed(),
    setTimer: (ms, fn) => systemClock.setTimer(ms > HOUR ? 4_000 : ms, fn),
  };
  const r = await runningHouse(t, { clock });
  const sensor = await r.house.device('Weather', { tellsEveryS: 2 });
  await sensor.add(TemperatureSensorDevice.with(PowerSourceServer.with('Battery')), 'main', {
    temperatureMeasurement: { measuredValue: 2_153 },
    powerSource: {
      ...{ status: 1, order: 0, description: 'Battery', batPercentRemaining: 120 },
      ...{ batChargeLevel: 0, batReplacementNeeded: false, batReplaceability: 2 },
    },
  });
  await sensor.node.start();
  const lamp = await r.house.lamp('Lamp');
  const [asleep, silent] = [
    await r.ask('pair', { proof: { code: sensor.code } }),
    await r.ask('pair', { proof: { code: lamp.code } }),
  ].map((p) => p.devices[0]?.id);
  await r.restart(() => {
    sensor.manners.isOff = true;
    lamp.manners.isOff = true;
  });
  const { reach } = await r.ask('describe', {});
  const of = (device: typeof asleep) => reach.find((x) => x.device === device);
  assert.deepEqual([of(asleep)?.state, of(asleep)?.isAwaited], ['sleeping', true]);
  assert.deepEqual([of(silent)?.state, of(silent)?.isAwaited], ['no_answer', undefined]);
  // Twice its hour is over.
  const end = await r.event('reach', (e) => e.reach.device === asleep && e.reach.state === 'no_answer');
  assert.equal(end.reach.isAwaited, undefined);
  // That it is gone is noticed late, and the house hears when it was last heard.
  assert.ok((end.reach.heardAt ?? Infinity) < end.reach.since);
  sensor.manners.isOff = false;
  const back = await r.event('reach', (e) => e.reach.device === asleep && e.reach.state === 'ok');
  assert.equal(back.reach.heardAt, undefined);
});
