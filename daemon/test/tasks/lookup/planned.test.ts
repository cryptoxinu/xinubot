import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOtherField, isPlannedAt, isSame, spelt } from '../../../src/tasks/lookup/planned.ts';
import { INPUTS, site } from '../compare/rows.ts';

const at = { task: { sources: [site('Rondo'), site('Kestrel')] }, inputs: INPUTS };

test('planned-only: only a value of the plan is planned, in one of its spellings, and only at a place of the task', () => {
  const is = (text: string, origin = 'https://rondo.example'): boolean => isPlannedAt(at, origin, text);
  for (const text of ['Lisbon', '2027-03-12', '12/03/2027', '03/19/2027', '19.03.2027', '7', '12 March 2027'])
    assert.ok(is(text), text);
  for (const text of [
    '',
    'lisbon please',
    'Lisbon ',
    '8',
    '2027-03-13',
    'CORP-4711',
    '2027-03-12 to 2027-03-19',
  ])
    assert.ok(!is(text), text);
  for (const origin of ['https://partner.example', 'https://rondo.example.net', 'http://rondo.example'])
    assert.ok(!is('Lisbon', origin), origin);
});

test('planned-only: a field that asks for somebody, or for a code, takes no value of the plan', () => {
  for (const name of ['Company code', 'E-mail', 'Your message', 'Password', 'Promo code', 'Phone', 'Card'])
    assert.ok(isOtherField(name), name);
  for (const name of ['Where to', 'Pick-up place', 'From day', 'Number of days', 'City', 'Postcard town'])
    assert.ok(!isOtherField(name), name);
});

test('follow-up-fresh: another first day changes what a fare search types, and not what a car search does', () => {
  const [place] = INPUTS;
  assert.ok(place !== undefined);
  const earlier = [place, { name: 'dates', value: '2027-03-11 to 2027-03-18', from: 'message' as const }];
  const fares = [
    { input: 'place', text: 'Lisbon' },
    { input: 'dates', part: 'from' as const, text: '2027-03-12' },
  ];
  const cars = [
    { input: 'place', text: 'Lisbon' },
    { input: 'dates', part: 'length' as const, text: '7' },
  ];
  assert.equal(spelt('2027-03-11 to 2027-03-18', 'length'), '7');
  assert.deepEqual([isSame(fares, INPUTS), isSame(cars, INPUTS)], [true, true]);
  assert.deepEqual([isSame(fares, earlier), isSame(cars, earlier)], [false, true]);
});
