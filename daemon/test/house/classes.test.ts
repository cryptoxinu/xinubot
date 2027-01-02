import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseLimits } from '@xinu/proto';
import { type Class, classOf, classOfPart } from '../../src/house/classes.ts';
import {
  ABILITIES,
  type Ability,
  type Kind,
  type Value,
  isAct,
  isTold,
  shownText,
} from '../../src/house/model.ts';

const HEATS = { heats: true };
/** The table of R-476, row by row. */
const TABLE: [Kind, Ability, Value, Class, HouseLimits?][] = [
  ['light', 'power', 'on', 'open'],
  ['light', 'colour', { hue: 1, saturation: 2 }, 'open'],
  ['plug', 'power', 'on', 'open'],
  ['plug', 'power', 'on', 'guarded', HEATS],
  ['plug', 'power', 'off', 'safer', HEATS],
  ['switch', 'power', 'off', 'open'],
  ['blind', 'cover', 100, 'open'],
  ['speaker', 'media', 'playing', 'open'],
  ['fan', 'level', 40, 'open'],
  ['vacuum', 'vacuum', 'cleaning', 'open'],
  ['thermostat', 'target', 160, 'open'],
  ['thermostat', 'target', 250, 'open'],
  ['thermostat', 'target', 251, 'guarded'],
  ['thermostat', 'target', 159, 'guarded'],
  ['thermostat', 'target', 280, 'open', { min: 160, max: 280 }],
  ['thermostat', 'mode', 'off', 'safer'],
  ['thermostat', 'mode', 'heat', 'guarded'],
  ['lock', 'lock', 'locked', 'safer'],
  ['lock', 'lock', 'unlocked', 'guarded'],
  ['lock', 'power', 'off', 'guarded'],
  ['garage', 'cover', 0, 'safer'],
  ['garage', 'cover', 1, 'guarded'],
  ['garage', 'cover', 'stop', 'guarded'],
  ['gate', 'cover', 0, 'safer'],
  ['gate', 'cover', 100, 'guarded'],
  ['gate', 'power', 'on', 'guarded'],
  ['alarm', 'mode', 'armed', 'safer'],
  ['alarm', 'mode', 'off', 'guarded'],
  ['alarm', 'power', 'off', 'guarded'],
  ['valve', 'power', 'off', 'safer'],
  ['valve', 'power', 'on', 'guarded'],
  ['cooker', 'power', 'off', 'safer'],
  ['cooker', 'power', 'on', 'guarded'],
  ['cooker', 'level', 0, 'guarded'],
  ['heater', 'power', 'off', 'safer'],
  ['heater', 'target', 200, 'guarded'],
  ['siren', 'power', 'off', 'guarded'],
  ['camera', 'power', 'off', 'guarded'],
  ['other', 'power', 'off', 'guarded'],
  ['light', 'lock', 'unlocked', 'guarded'],
];

test('house.classes: the class of an act is the table of R-476', () => {
  for (const [kind, ability, value, wanted, limits = {}] of TABLE)
    assert.equal(
      classOf(kind, ability, value, limits),
      wanted,
      `${kind} ${ability} ${JSON.stringify(value)}`,
    );
});

test('house.classes: a part whose plain use needs a signature is guarded as a whole', () => {
  for (const kind of [
    'lock',
    'garage',
    'gate',
    'alarm',
    'valve',
    'cooker',
    'heater',
    'siren',
    'camera',
    'other',
  ] as const)
    assert.equal(classOfPart(kind, {}), 'guarded', kind);
  for (const kind of ['light', 'plug', 'blind', 'thermostat', 'sensor'] as const)
    assert.equal(classOfPart(kind, {}), 'open', kind);
  assert.equal(classOfPart('plug', HEATS), 'guarded');
});

test('house.classes: every ability takes its own values only, and what only tells takes none', () => {
  const never: Value[] = ['toggle', 'ON', 101, -1, 1.5, null, true, {}, [], { hue: 361, saturation: 0 }];
  for (const ability of ABILITIES)
    for (const value of never) {
      // A temperature of 10.1 degrees is one.
      if (ability === 'target' && value === 101) continue;
      assert.equal(isAct(ability, value, {}), false, `${ability} ${JSON.stringify(value)}`);
    }
  for (const ability of ['sensor', 'energy', 'camera'] as const) {
    assert.equal(isAct(ability, 'present', {}), false);
    assert.equal(isAct(ability, { watts: 1 }, {}), false);
  }
  assert.ok(isAct('mode', 'heat', { modes: ['heat', 'off'] }));
  assert.ok(!isAct('mode', 'cool', { modes: ['heat', 'off'] }));
  assert.ok(isTold('sensor', { temperature: 214, motion: true }));
  assert.ok(!isTold('sensor', { picture: 'data' }));
});

test('house.classes: text from the network has one line, an end, and no mark that nobody sees', () => {
  assert.equal(shownText('  Hall\u0000\n light\u202e \ufeff'), 'Hall light');
  assert.equal(shownText('x'.repeat(2000)).length, 64);
  assert.equal(shownText('\u{1F600}'.repeat(40)).length, 64);
  assert.equal(shownText('\ud800lamp'), 'lamp');
});
