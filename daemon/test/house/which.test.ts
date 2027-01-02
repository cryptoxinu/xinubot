import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HousePart, HouseView } from '@xinu/proto';
import { houseCommands } from '../../src/house/commands.ts';
import { OWN } from '../../src/house/far/where.ts';
import { housesIn, readIn, thereIn, without } from '../../src/house/far/which.ts';

const LAKE = `dev_${'1'.padStart(26, '0')}`;
const part = (id: string, name: string, room: string, home?: string): HousePart =>
  ({
    ...{ id, name, room, kind: 'light', nameBy: 'owner', reach: 'ok', class: 'free', leaveAlone: false },
    ...{ abilities: ['power'], limits: {}, state: [] },
    ...(home === undefined ? {} : { home }),
  }) as unknown as HousePart;
/** A kitchen in both houses, a study in one and a boat shed in the other. */
const two = (name = 'Lake house', more: HousePart[] = []): HouseView =>
  ({
    parts: [
      part('own_kitchen', 'Kitchen lamp', 'rm_1'),
      part('own_desk', 'Desk lamp', 'rm_2'),
      part('lake_kitchen', 'Kitchen lamp', 'rm_3', LAKE),
      part('lake_shed', 'Shed lamp', 'rm_4', LAKE),
      ...more,
    ],
    rooms: [
      { id: 'rm_1', name: 'Kitchen' },
      { id: 'rm_2', name: 'Study' },
      { id: 'rm_3', name: 'Kitchen', home: LAKE },
      { id: 'rm_4', name: 'Boat shed', home: LAKE },
    ],
    ...{ groups: [], names: [], links: [], candidates: [] },
    homes: [{ id: LAKE, name, place: 'here', line: '' }],
  }) as unknown as HouseView;
/** Each house in which the words mean something, with the parts that they mean there. */
const read = (words: string, view = two()): Record<string, string[]> =>
  Object.fromEntries(
    readIn(words, housesIn(view), (said, h) => houseCommands.read(said, h.view, 'en')).readings.map((x) => [
      x.house.id === OWN ? 'own' : 'lake',
      x.means.do === 'act' ? [...x.means.parts, ...x.means.same].sort() : [x.means.do],
    ]),
  );

test('house.which: an order that names a house is one for that house, however it is said', () => {
  for (const words of [
    'Turn off the kitchen lamp at the lake house',
    'turn off the kitchen lamp in the Lake House',
    'At the lake house, turn off the kitchen lamp',
    "turn off the lake house's kitchen lamp",
    'turn off the lake house kitchen lamp',
    'turn the kitchen lamp off at the lake-house',
  ])
    assert.deepEqual(read(words), { lake: ['lake_kitchen'] }, words);
  assert.deepEqual(read('turn on the lake house lights'), { lake: ['lake_kitchen', 'lake_shed'] });
  assert.deepEqual(read('turn off the kitchen lamp at home'), { own: ['own_kitchen'] });
  assert.deepEqual(read('turn off everything at the lake house'), { lake: ['lake_kitchen', 'lake_shed'] });
});

test('house.which: an order that names none is for each house in which there is such a thing', () => {
  assert.deepEqual(read('turn off the kitchen lamp'), { own: ['own_kitchen'], lake: ['lake_kitchen'] });
  assert.deepEqual(read('turn off the desk lamp'), { own: ['own_desk'] });
  assert.deepEqual(read('turn off the lights in the boat shed'), { lake: ['lake_shed'] });
  assert.deepEqual(read('how do I sell the lake house'), {});
});

test('house.which: two houses in one sentence, and a thing that is not in the house that is named, go to a model', () => {
  assert.deepEqual(read('turn off the kitchen lamp at home and at the lake house'), {});
  assert.deepEqual(read('turn off the desk lamp at the lake house'), {});
});

test('house.which: a room with the name of a house keeps its own meaning, and a name may hold another one', () => {
  const office = two('Office', [part('own_office', 'Office lamp', 'rm_2')]);
  assert.deepEqual(read('turn off the office lamp', office), { own: ['own_office'] });
  assert.deepEqual(read('turn off the kitchen lamp at the office', office), { lake: ['lake_kitchen'] });
  assert.deepEqual(read('turn off the kitchen lamp at the summer home', two('Summer home')), {
    lake: ['lake_kitchen'],
  });
});

test('house.which: for a look a named house comes first, and a room of its name only where the thing is there', () => {
  type Has = Record<string, string[]>;
  const look = (words: string, has: Has, name = 'Office'): string[] =>
    thereIn(words, housesIn(two(name)), ({ id }) => {
      const names = has[id === OWN ? 'own' : 'lake'];
      return names === undefined ? null : { means: true, names };
    }).readings.map((x) => (x.house.id === OWN ? 'own' : 'lake'));
  const both: Has = { own: ['Porch camera', 'Office'], lake: ['Porch camera'] };
  assert.deepEqual(look('look through the porch camera at the office', both), ['lake']);
  // Not said to be there: the house of that name has no camera, and the room has one.
  assert.deepEqual(look('look through the office camera', { own: ['Office'] }), ['own']);
  // No camera in that house, and none in a room of that name: cameras elsewhere are not meant.
  assert.deepEqual(look('look through the camera at the office', { own: ['Porch camera'] }), []);
  // A longer name that is said whole is that thing.
  assert.deepEqual(look('look through the office door camera', { ...both, own: ['Office door camera'] }), [
    'own',
  ]);
  // Where it is comes before a longer name, also when that is said whole.
  const door: Has = { own: ['Office door camera'], lake: ['Porch camera'] };
  assert.deepEqual(look('look at the office door camera', door), ['own']);
  for (const [words, name] of [
    ['look at the office door camera at the office', 'Office'],
    ['at the office, look through the office door camera', 'Office'],
    ['who is at the front door in the office? Use the office door camera', 'The office'],
  ] as const)
    assert.deepEqual(look(words, door, name), ['lake'], words);
  const inName: Has = { own: ['Camera at the office'], lake: ['Porch camera'] };
  assert.deepEqual(look('look through the camera at the office', inName), ['lake']);
  assert.deepEqual(look('look through the porch camera', both), ['own', 'lake']);
  assert.deepEqual(look('the porch camera at home and at the office', both), []);
});

test('house.which: what is said to be in a house without such a thing is not looked for in another one', () => {
  const look = (words: string, own: string[], name = 'Office'): string[] =>
    thereIn(words, housesIn(two(name)), ({ id }) =>
      id === OWN ? { means: true, names: own } : null,
    ).readings.map((x) => x.house.id);
  for (const [words, own, name] of [
    ['Look through the porch camera at the Office', ['Porch camera', 'Office'], 'Office'],
    ['at the office, look through the porch camera', ['Porch camera', 'Office'], 'The office'],
    ['who is in the office', ['Office'], 'Office'],
    ['look at the office door camera at the office', ['Office door camera', 'Office'], 'Office'],
    ['look through the camera at the office', ['Camera at the office'], 'Office'],
  ] as const)
    assert.deepEqual(look(words, [...own], name), [], words);
  assert.deepEqual(look('look through the porch camera', ['Porch camera', 'Office']), [OWN]);
});

test('house.which: a name is text and no pattern, and with one house nothing is looked for', () => {
  assert.deepEqual(without('turn it off at (a+)+$', '(a+)+$'), ['turn it off', 'turn it off at']);
  assert.deepEqual(without('turn off the lamp', 'Lake house'), []);
  assert.deepEqual(without('at the lake '.repeat(40), 'Lake house'), []);
  const one = two();
  delete one.homes;
  assert.deepEqual(
    housesIn(one).map((h) => h.view),
    [one],
  );
});
