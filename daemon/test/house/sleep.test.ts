import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PowerSourceServer } from '@matter/node/behaviors/power-source';
import { OnOffLightDevice } from '@matter/node/devices/on-off-light';
import { TemperatureSensorDevice } from '@matter/node/devices/temperature-sensor';
import type { HouseReach } from '@xinu/proto';
import type { Paired } from '@xinu/proto/house';
import { systemClock } from '../../src/clock.ts';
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
  await sensor.add(TemperatureSensorDevice.with(PowerSourceServer.with('Battery')), 'main', {
    temperatureMeasurement: { measuredValue: 2_153 },
    powerSource: {
      ...{ status: 1, order: 0, description: 'Battery', batPercentRemaining: 120 },
      ...{ batChargeLevel: 0, batReplacementNeeded: false, batReplaceability: 2 },
    },
  });
  await sensor.node.start();
  const lamp = await r.house.device('Lamp', { tellsEveryS: 2 });
  await lamp.add(OnOffLightDevice, 'main');
  await lamp.node.start();
  const paired = [
    await r.ask('pair', { proof: { code: sensor.code } }),
    await r.ask('pair', { proof: { code: lamp.code } }),
  ];
  const [asleep, silent] = paired.map((p) => p.devices[0]?.id);
  // Each has spoken by itself, so from here on its silence is noticed.
  await sensor.set('temperatureMeasurement', { measuredValue: 1_000 });
  await lamp.set('onOff', { onOff: true });
  await r.event('state', (e) => JSON.stringify(e.state.value) === '{"temperature":100,"battery":60}');
  await r.event('state', (e) => e.state.value === 'on');

  r.events.length = 0;
  sensor.manners.isOff = true;
  lamp.manners.isOff = true;
  const reaches = (device: Paired['devices'][number]['id'] | undefined): HouseReach[] =>
    r.events.flatMap((e) => (e.event === 'reach' && e.reach.device === device ? [e.reach.state] : []));
  // The library gives a device its interval and the time of its repeats before it calls it gone.
  const end = performance.now() + 100_000;
  while (reaches(asleep).length < 2 || reaches(silent).length < 1) {
    if (performance.now() > end) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(reaches(asleep), ['sleeping', 'no_answer']);
  assert.deepEqual(reaches(silent), ['no_answer']);
});
