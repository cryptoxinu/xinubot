import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuleCheck, TaskSource } from '../../src/tasks/schema/types.ts';
import { checkFor, unclearIn } from '../../src/tasks/teach/checks.ts';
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
  // Small numbers as people say them.
  ['At most one stop.', 'stops max 1'],
  ['Never more than two people.', 'people max 2'],
  ['Only tables for at least twelve people.', 'people min 12'],
  ['Three stars or more.', 'rating min 3'],
  ['Never above ten euros.', 'price max 10 EUR'],
  ['Only one stop.', null],
  ['At least two and a half stars.', null],
  ['Under two hundred dollars.', null],
  ['Never book flights over ten hours.', null],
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
  ['Between 3 and 4 stars.', null],
  ['From 100 to 200 dollars.', null],
  // An hour of the day, an exact number and a number in words forbid no booking as a whole.
  ['Never book before 8 am.', '{"kind":"ask_before","act":["book"]}'],
  ['Never book after 22:00.', '{"kind":"ask_before","act":["book"]}'],
  ['Never book above thirty dollars.', null],
  ['Exactly 4 stars.', null],
  ['No longer than 10 hours.', null],
  ['Within 200 dollars.', 'price max 200 USD'],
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
    act: ['book'],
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
  assert.equal(checkOf('Never book flights over 10 hours.', { kind: 'never_act', act: ['book'] }), undefined);
  assert.deepEqual(checkOf('Only hotels above 4 stars.', limit), {
    kind: 'limit',
    field: 'rating',
    op: 'min',
    value: '4',
  });
  // Nor does it in a language that code does not read, or for a time alone.
  const euros = { kind: 'limit', field: 'price', op: 'max', value: '900 EUR' };
  assert.equal(checkOf('El precio no pase de 900 euros.', { ...euros, field: 'precio' }), undefined);
  assert.equal(checkOf('The price is never above 900 euros in July.', euros), undefined);
  assert.equal(checkOf('Always cap the price at 900 euros in July.', euros), undefined);
  // English words that code does not know as a bound are left to the model, as before.
  assert.deepEqual(checkOf('Always cap the price at 900 euros.', euros), euros);
  assert.equal(checkOf('Always cap the price at 900 euros per person.', euros), undefined);
  assert.equal(checkOf('Nie ponad 900 euro price.', euros), undefined);
  // The ban of the model holds no longer than the words say.
  const never = { kind: 'never_act', act: ['book'] };
  assert.deepEqual(checkOf('Avoid any booking in July.', never), { kind: 'ask_before', act: ['book'] });
  assert.deepEqual(checkOf('Avoid any booking.', never), never);
});

test('limit-direction: a limit for a time, an unknown place or some things is none for always and everywhere', () => {
  for (const words of [
    'Never above 900 euros in July.',
    'In summer, never above 900 euros.',
    'On weekends stay under 200 dollars.',
    'At most 200 dollars until December.',
    'Never above 900 euros during the holidays.',
    'Never above 900 euros on Skylark.',
    'Never above 900 euros in Paris.',
    'Flights to Japan at most 900 euros.',
    'At most 900 euros for business class.',
    'Never above 900 euros unless it is direct.',
    'Im Juli nie über 900 Euro.',
    'Never book above 900 euros in July.',
    'Only hotels above 4 stars in Paris.',
  ]) {
    assert.equal(checkFor(words, []), undefined, words);
    assert.equal(unclearIn(words, []), null, words);
  }
  assert.equal(unclearIn('Hotels above 4 stars in Paris.', []), null);
  // These narrow nothing.
  for (const words of [
    'From now on never above 900 euros.',
    'Never above 900 euros at any time.',
    'Never above 900 euros in total.',
    'In general, at most 900 euros.',
    'Never pay more than 900 euros for a flight.',
    'Never above 900 euros at all.',
    'Always look for an offer under 900 euros.',
  ])
    assert.match(shown(checkFor(words, [])) ?? '', /^(?:price|total) max 900 EUR$/u, words);
});

test('limit-direction: a limit in a language that code does not read is no check', () => {
  for (const words of [
    'Nunca más de 900 euros.',
    'Jamais plus de 900 euros.',
    'Inte under 900 euros.',
    'Nooit meer dan 900 euro.',
    'Mai sopra 900 euro.',
    'Не дороже 900 евро.',
    '900ユーロまで。',
  ])
    assert.equal(checkFor(words, []), undefined, words);
  assert.deepEqual(checkFor('Nunca reservar.', []), { kind: 'never_act', act: ['book'] });
});

const PLACES: TaskSource[] = [
  { id: 'kestrel', label: 'Kestrel', origin: 'https://kestrel.example', route: 'browser' },
  { id: 'fares', label: 'fares on Farefinch', route: 'browser' },
];
test('limit-direction: a limit by the piece is none for the whole price', () => {
  for (const words of [
    'Under 200 dollars per night.',
    'Under 200 dollars a night.',
    'At most $200 a person.',
    'At most 200 dollars each.',
    'Never above 200 dollars per month.',
    'Up to 200 dollars a day.',
    'At most $200/night.',
    'Under 200 dollars for each person.',
    'At most ten euros a bottle.',
    'Per person never above 200 dollars.',
    'A nightly rate under 200 dollars.',
    'Never more than 1 stop each way.',
    'Höchstens 200 Euro pro Nacht.',
    'Over 200 dollars per night.',
  ]) {
    assert.equal(checkFor(words, []), undefined, words);
    assert.equal(unclearIn(words, []), null, words);
  }
  for (const words of [
    'Never pay more than 200 dollars for a ticket.',
    'Check each site, at most 200 dollars.',
    'Every flight under 200 dollars.',
  ])
    assert.equal(shown(checkFor(words, [])), 'price max 200 USD', words);
});

test('limit-direction: a ban with a time, a place or an exception asks first, and one without stays a ban', () => {
  const ask = { kind: 'ask_before', act: ['book'] };
  for (const words of [
    'Never book in July.',
    'In July, never book anything.',
    'Never book on weekends.',
    'Never book anything in Paris.',
    'Never book on Kestrel.',
    'Never book anything on Farefinch.',
    'Never book anything, unless it is refundable.',
    'Never book anything except trains.',
    'Never book until I say so.',
    'Never book if it is not refundable.',
    'Nie im Juli buchen.',
    'Nunca reservar en julio.',
  ])
    assert.deepEqual(checkFor(words, PLACES), ask, words);
  for (const words of [
    'Never book anything.',
    'Do not book.',
    'Never book anything for me.',
    'Never book anything at all.',
    'Never book anything on my behalf.',
    'Never book anything, and show the prices in a table.',
    'Never book anything but show me the fares in July.',
    'When I ask for travel, never book anything.',
    'Compare the fares in Paris without booking.',
    'Look for hotels in Paris and never book.',
    'Nie buchen.',
    'Nunca reservar nada.',
  ])
    assert.deepEqual(checkFor(words, PLACES), { kind: 'never_act', act: ['book'] }, words);
  const origin = 'https://kestrel.example';
  for (const words of ['Never look at Kestrel in July.', 'Never use Kestrel, unless Farefinch is down.'])
    assert.deepEqual(checkFor(words, PLACES), { kind: 'ask_site', origin }, words);
  for (const words of ['Never use Kestrel.', 'Never go to Kestrel, and compare in a table.'])
    assert.deepEqual(checkFor(words, PLACES), { kind: 'never_site', origin }, words);
});

test('limit-direction: a limit at one place neither forbids that place nor holds at the others', () => {
  for (const words of [
    'Never above 900 euros on Kestrel.',
    'On Kestrel, never above 900 euros.',
    'Never go to Kestrel for more than 900 euros.',
    'At Kestrel stay under 900 euros.',
    'Nothing above 900 euros on Farefinch.',
    'Never book on Kestrel above 900 euros.',
  ])
    assert.equal(checkFor(words, PLACES), undefined, words);
  for (const words of ['Never look at Kestrel.', 'Never look at Kestrel, and stay under 900 euros.'])
    assert.deepEqual(
      checkFor(words, PLACES),
      { kind: 'never_site', origin: 'https://kestrel.example' },
      words,
    );
});

test('limit-direction: what can be read two ways has two readings, and each said by itself is its limit', () => {
  for (const [words, least, most] of [
    ['Hotels above 4 stars.', 'at least 4 stars', 'at most 4 stars'],
    ['Over 200 dollars.', 'at least 200 dollars', 'at most 200 dollars'],
    ['Over $200 in total.', 'at least $200 in total', 'at most $200 in total'],
    ['A rating above 4.', 'rating at least 4', 'rating at most 4'],
    ['No breakfast under four stars.', 'at least 4 stars', 'at most 4 stars'],
    ['Under 4 stars is too shabby.', 'at least 4 stars', 'at most 4 stars'],
    ['Flights over 2 stops.', 'at least 2 stops', 'at most 2 stops'],
  ] as const) {
    const readings = unclearIn(words, PLACES)?.readings ?? [];
    assert.deepEqual(
      readings.map((r) => r.say),
      [least, most],
      words,
    );
    for (const { say, check } of readings) assert.deepEqual(checkFor(say, PLACES), check, say);
  }
  for (const words of [
    'Only hotels above 4 stars.',
    'Tell me when it is under 200 dollars.',
    'Nothing from 4 stars up.',
    'Hotels from 4 stars up to 5.',
    'Hotels above 4 stars on Kestrel.',
    'Never book anything.',
  ])
    assert.equal(unclearIn(words, PLACES), null, words);
});
