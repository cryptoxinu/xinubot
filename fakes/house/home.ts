import { ColorTemperatureLightDevice } from '@matter/node/devices/color-temperature-light';
import { ContactSensorDevice } from '@matter/node/devices/contact-sensor';
import { DoorLockDevice } from '@matter/node/devices/door-lock';
import { OnOffPlugInUnitDevice } from '@matter/node/devices/on-off-plug-in-unit';
import { TemperatureSensorDevice } from '@matter/node/devices/temperature-sensor';
import type { SimulatedHouse } from './house.ts';

/** A home with one of most things, for a hand to try Rooms with: what is ready to be added, and what is only heard. */
export async function fillHome(house: SimulatedHouse): Promise<void> {
  await house.lamp('Desk lamp');
  await house.lamp('Bedroom lamp', { dims: false });
  const ceiling = await house.device('Kitchen ceiling');
  await ceiling.add(ColorTemperatureLightDevice, 'main', {
    colorControl: {
      ...{ colorMode: 2, enhancedColorMode: 2, colorTemperatureMireds: 370 },
      ...{ colorTempPhysicalMinMireds: 153, colorTempPhysicalMaxMireds: 500 },
      ...{ coupleColorTempToLevelMinMireds: 153, startUpColorTemperatureMireds: null },
    },
  });
  const kettle = await house.device('Kettle');
  await kettle.add(OnOffPlugInUnitDevice, 'main');
  const door = await house.device('Front door');
  await door.add(DoorLockDevice, 'main', {
    doorLock: { lockState: 2, lockType: 0, actuatorEnabled: true, operatingMode: 0 },
  });
  const weather = await house.device('Hall temperature');
  await weather.add(TemperatureSensorDevice, 'main', { temperatureMeasurement: { measuredValue: 2_153 } });
  const window = await house.device('Kitchen window');
  await window.add(ContactSensorDevice, 'main', { booleanState: { stateValue: true } });
  for (const d of [ceiling, kettle, door, weather, window]) await d.node.start();
  // One that says yes and does nothing, and one that takes its time.
  await house.lamp('Lamp that lies', { lies: true });
  await house.lamp('Slow lamp', { delayMs: 900 });
  await house.bridge('Bridge', 12, ['Living room', 'Kitchen', 'Hall']);
  house.others.add({ type: '_hap._tcp', name: 'Old plug', host: 'old-plug', text: { md: 'P1', ci: '7' } });
}
