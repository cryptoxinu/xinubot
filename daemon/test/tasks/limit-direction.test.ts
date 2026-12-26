import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuleCheck } from '../../src/tasks/schema/types.ts';
import { checkFor } from '../../src/tasks/teach/checks.ts';
import { TRAVEL, TRAVEL_WRITTEN, made, typed } from './words.ts';

/** What each form must become: field, direction and value, or null where the rule holds by its words alone. */
const TABLE: readonly [string, string | null][] = [
  // Stars.
  ['Only hotels above 4 stars.', 'rating min 4'],
  ['Only over 4 stars.', 'rating min 4'],
  ['Only hotels with more than 3 stars.', 'rating min 3'],
  ['Hotels above 4 stars only.', 'rating min 4'],
  ['Always above 4 stars.', 'rating min 4'],
  ['Only hotels under 4 stars.', 'rating max 4'],
  ['At least 4 stars.', 'rating min 4'],
  ['Minimum 4 stars.', 'rating min 4'],
  ['4 stars or more.', 'rating min 4'],
  ['Hotels from 4 stars up.', 'rating min 4'],
  ['Only hotels from 4 stars upwards.', 'rating min 4'],
  ['At most 4 stars.', 'rating max 4'],
  ['Up to 4 stars.', 'rating max 4'],
  ['Never below 4 stars.', 'rating min 4'],
  ['Nothing under 4 stars.', 'rating min 4'],
  ['No hotels under 4 stars.', 'rating min 4'],
  ['Skip anything below 4 stars.', 'rating min 4'],
  ['It can’t be under 4 stars.', 'rating min 4'],
  ['No less than 4 stars.', 'rating min 4'],
  ['Never above 4 stars.', 'rating max 4'],
  ['Skip hotels over 4 stars.', 'rating max 4'],
  ['Only a rating above 4.', 'rating min 4'],
  // Money.
  ['Nothing above 200 dollars.', 'price max 200 USD'],
  ['Never over $200.', 'price max 200 USD'],
  ['No flights above 200 dollars.', 'price max 200 USD'],
  ['Skip hotels over 200 dollars.', 'price max 200 USD'],
  ['No more than 200 dollars.', 'price max 200 USD'],
  ['Never pay more than 200 dollars.', 'price max 200 USD'],
  ['Must not exceed 200 dollars.', 'price max 200 USD'],
  ['At most 200 dollars.', 'price max 200 USD'],
  ['Up to 200 dollars.', 'price max 200 USD'],
  ['200 dollars max.', 'price max 200 USD'],
  ['Stay under 200 dollars.', 'price max 200 USD'],
  ['Only under 200 dollars.', 'price max 200 USD'],
  ['Less than 200 dollars in total.', 'total max 200 USD'],
  ['The fastest flights under 200 dollars.', 'price max 200 USD'],
  ['Whenever I ask for a gift stay below 40 euros.', 'price max 40 EUR'],
  ['Nothing below 200 dollars.', 'price min 200 USD'],
  ['At least 200 dollars.', 'price min 200 USD'],
  ['Only above 200 dollars.', 'price min 200 USD'],
  ['From 200 dollars up.', 'price min 200 USD'],
  ['Nie über 900 Euro.', 'price max 900 EUR'],
  ['Mindestens 4 Sterne.', 'rating min 4'],
  // Stops and people are whole numbers, and a limit holds its own number in.
  ['Never more than 1 stop.', 'stops max 1'],
  ['At most 1 stop.', 'stops max 1'],
  ['Up to 2 stops.', 'stops max 2'],
  ['Only flights with less than 2 stops.', 'stops max 1'],
  ['Skip flights with more than 1 stop.', 'stops max 1'],
  ['Only tables for at least 6 people.', 'people min 6'],
  ['Only tables for more than 6 people.', 'people min 7'],
  ['No less than 6 people.', 'people min 6'],
  ['From 6 people up.', 'people min 6'],
  ['Never more than 6 people.', 'people max 6'],
  ['Under 6 people.', 'people max 5'],
  // The value of a limit has no unit of time, so hours hold by their words, and never bound a price.
  ['Never more than 10 hours.', null],
  ['Cheap flights under 10 hours.', null],
  ['At least 2 hours between flights.', null],
  ['Only the fastest, from 2 hours up.', null],
  ['Never book flights over 10 hours.', null],
  // Two readings, or something else than a limit.
  ['Hotels above 4 stars.', null],
  ['Over 200 dollars.', null],
  ['Not only hotels above 4 stars.', null],
  ['Everything except hotels under 4 stars.', null],
  ['No breakfast under 4 stars.', null],
  ['No stops under 900 euros.', null],
  ['Never book a flight with stops under 900 euros.', null],
  ['Skip motels and hotels under 4 stars.', null],
  ['Nothing from 4 stars up.', null],
  ['Never up to 200 dollars.', null],
  ['Under 4 stars is too shabby.', null],
  ['Under 4 stars: no.', null],
  ['Tell me when it is under 200 dollars.', null],
  ['Warn me above 200 dollars.', null],
  // One check holds one limit.
  ['Hotels from 4 stars up to 5.', null],
  ['Only above 4 stars and under 200 dollars.', null],
];
const shown = (c: RuleCheck | undefined): string | null =>
  c === undefined ? null : c.kind === 'limit' ? `${c.field} ${c.op} ${c.value}` : JSON.stringify(c);

test('limit-direction: each form of a bound becomes its limit, and none where it can be read two ways', () => {
  assert.deepEqual(
    TABLE.map(([words]) => [words, shown(checkFor(words, []))]),
    TABLE.map((row) => [...row]),
  );
});

test('limit-direction: a bound beside another rule leaves that rule as it is', () => {
  assert.deepEqual(checkFor('Never book anything, and stay under 10 hours.', []), {
    kind: 'never_act',
    act: 'book',
  });
  assert.deepEqual(checkFor('Show at least 3 options with the price.', []), {
    kind: 'must_show',
    field: 'price',
  });
});

test('limit-direction: where code is not sure which way a bound goes, the direction of the model does not count', () => {
  const checkOf = (words: string, check: object): RuleCheck | undefined => {
    const { task } = made([typed(`${TRAVEL} ${words}`)], { ...TRAVEL_WRITTEN, rules: [{ words, check }] });
    const rule = task.rules.find((r) => r.words.includes(words.replace(/\.$/, '')));
    assert.ok(rule, words);
    return rule.check;
  };
  const limit = { kind: 'limit', field: 'stars', op: 'max', value: '4' };
  assert.equal(checkOf('Hotels above 4 stars.', limit), undefined);
  assert.equal(checkOf('Never book flights over 10 hours.', { kind: 'never_act', act: 'book' }), undefined);
  assert.deepEqual(checkOf('Only hotels above 4 stars.', limit), {
    kind: 'limit',
    field: 'rating',
    op: 'min',
    value: '4',
  });
  // Words that code does not know as a bound are left to the model, as before.
  const spanish = { kind: 'limit', field: 'precio', op: 'max', value: '900 EUR' };
  assert.deepEqual(checkOf('El precio no pase de 900 euros.', spanish), spanish);
});
