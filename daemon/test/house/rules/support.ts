import type { RuleHouse } from '../../../src/house/rules/types.ts';
import { idOf, viewOf } from '../support/view.ts';

/** Berlin, rounded to a tenth of a degree. */
export const PLACE = { lat: 525, lon: 134, tz: 'Europe/Berlin' };
const [HALL, READING, FISH, SENSOR, WINDOW, DOOR, BLIND, HEATING, RADIO, OVEN, BUTTON, WASHER, NIGHT] =
  Array.from({ length: 13 }, (_, i) => idOf('prt', i)) as [
    ...[
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ],
  ];
export const ID = {
  ...{ HALL, READING, FISH, SENSOR, WINDOW, DOOR, BLIND, HEATING, RADIO, OVEN, BUTTON, WASHER, NIGHT },
  ...{ EVENING: idOf('grp', 0), UPSTAIRS: idOf('grp', 1) },
};

/** A small house with one thing of each kind that a rule can speak of. */
export function smallHouse(place: RuleHouse['place'] = PLACE): RuleHouse {
  const view = viewOf({
    things: [
      { name: 'Hall light', kind: 'light', state: { power: 'off', level: 80 } },
      { name: 'Reading lamp', kind: 'light', state: { power: 'on', level: 40 } },
      { name: 'Fish tank', kind: 'plug', state: { power: 'on' } },
      {
        name: 'Hall sensor',
        kind: 'sensor',
        state: { sensor: { motion: false, temperature: 205, light: 90 } },
      },
      { name: 'Kitchen window', kind: 'sensor', state: { sensor: { contact: true, battery: 80 } } },
      { name: 'Front door', kind: 'lock', state: { lock: 'locked' } },
      { name: 'Blind', kind: 'blind', state: { cover: { position: 100, moving: false } } },
      {
        name: 'Heating',
        kind: 'thermostat',
        state: { target: 200, mode: 'heat' },
        limits: { modes: ['heat', 'off'] },
      },
      { name: 'Radio', kind: 'speaker', state: { media: { play: 'paused', volume: 20 } } },
      { name: 'Oven', kind: 'plug', state: { power: 'off' }, limits: { heats: true } },
      { name: 'Hall button', kind: 'sensor', state: { sensor: { battery: 90 } } },
      { name: 'Washer', kind: 'plug', state: { power: 'on', energy: { watts: 3 } } },
      { name: 'Night light', kind: 'light', state: { power: 'on' }, leaveAlone: true },
    ],
    groups: [
      { name: 'Evening', kind: 'scene', members: ['Hall light', 'Reading lamp'] },
      { name: 'Upstairs', kind: 'group', members: ['Reading lamp', 'Night light', 'Fish tank'] },
    ],
  });
  const groups = view.groups.map((g) =>
    g.kind === 'scene'
      ? { ...g, members: g.members.map((m) => ({ ...m, set: [{ ability: 'power' as const, value: 'on' }] })) }
      : g,
  );
  return { parts: view.parts, groups, place };
}
