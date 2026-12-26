import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { asItLeaves, townAsItLeaves } from '../../src/lookups/leaving.ts';
import { openNow, placeFacts, placesView } from '../../src/lookups/places/answer.ts';
import { type Place, boxAround, kmBetween, readPlaces } from '../../src/lookups/places/finder.ts';
import { zonesOf } from '../../src/lookups/places/zones.ts';
import { clockText, degrees, distance, rainfall, speed, unitsOf } from '../../src/lookups/units.ts';
import { dayAnswer, dayFacts, weatherView } from '../../src/lookups/weather/answer.ts';
import { type Forecast, readForecast, readTowns } from '../../src/lookups/weather/forecast.ts';
import { checkView } from '../../src/views/check.ts';
import { forecastAnswer, place, town } from '../support/lookup-answers.ts';
import { codeIs } from '../support/temp-store.ts';
import { context } from '../views/support.ts';

/** A Tuesday, 15:30 in Lisbon and London. */
const NOW = Date.parse('2027-03-09T15:30:00Z');
const forecast = (wet = 1): Forecast => ({
  ...readForecast(forecastAnswer({ zone: 'Europe/Lisbon', now: NOW, wet })),
  readAt: NOW,
});
const [CREDIT, UNITS] = ['Source', 'metric' as const];
/** The view as the daemon would store it: it has no fault, and nothing had to be left out of it. */
const drawn = (view: JsonObject): string => {
  const found = checkView(view, context({ by: 'engine', now: NOW, zone: 'Europe/Lisbon', untrusted: true }));
  assert.deepEqual([found.faults, found.mended, found.leftOut], [[], [], []], JSON.stringify(view));
  return JSON.stringify(found.whole);
};

test('units: by what was said, else by where the owner is', () => {
  assert.deepEqual(
    ['Europe/Lisbon', 'Europe/London', 'America/Denver', 'America/Toronto', 'Pacific/Honolulu', 'UTC'].map(
      (z) => unitsOf({}, z),
    ),
    ['metric', 'uk', 'us', 'metric', 'us', 'metric'],
  );
  assert.equal(unitsOf({ units: 'metric' }, 'America/Denver'), 'metric');
  assert.equal(unitsOf({ units: 'other' }, 'America/Denver'), 'us');
  assert.deepEqual([degrees(-0.4, 'metric'), degrees(20, 'us')], ['0°', '68°']);
  assert.deepEqual(
    [speed(16.1, 'uk'), rainfall(4.84, 'metric'), rainfall(5, 'us')],
    ['10 mph', '4.8 mm', '0.2 in'],
  );
  assert.deepEqual(
    [distance(0.348, 'metric'), distance(1.52, 'metric'), distance(1.7, 'uk')],
    ['350 m', '1.5 km', '1.1 mi'],
  );
  assert.deepEqual(
    [clockText(1080, 'metric'), clockText(1080, 'us'), clockText(1440, 'us')],
    ['18:00', '6:00 PM', '12:00 AM'],
  );
});

test('zones: one for most countries, all that are possible for a state with two, none for a guess', () => {
  assert.ok(zonesOf('DE').includes('Europe/Berlin'));
  assert.deepEqual(zonesOf('US', 'US-CA'), ['America/Los_Angeles']);
  assert.deepEqual(zonesOf('US', 'US-TN'), ['America/New_York', 'America/Chicago']);
  assert.deepEqual(
    [zonesOf('PT', 'PT-11'), zonesOf('PT', 'PT-20')],
    [['Europe/Lisbon'], ['Atlantic/Azores']],
  );
  assert.ok(zonesOf('US').length > 5);
  assert.deepEqual([zonesOf(''), zonesOf('x1')], [[], []]);
});

test('forecast.read: the form of the documentation and nothing else, and what is missing stays missing', () => {
  const f = forecast();
  assert.deepEqual(
    [f.zone, f.days.length, f.hours.length, f.now.temperature],
    ['Europe/Lisbon', 10, 240, 13.6],
  );
  const right = forecastAnswer({ zone: 'Europe/Lisbon', now: NOW });
  const daily = right['daily'] as JsonObject;
  const gaps = { ...daily, precipitation_probability_max: Array.from({ length: 10 }, () => null) };
  assert.equal(readForecast({ ...right, daily: gaps }).days[0]?.chance, null);
  for (const wrong of [
    ...[null, [], 'x', {}, { ...right, timezone: 'Mars/Base' }, { ...right, hourly: {} }],
    { ...right, daily: { ...daily, weather_code: [1] } },
    { ...right, daily: { ...daily, time: ['tomorrow'] } },
  ])
    assert.throws(() => readForecast(wrong), JSON.stringify(wrong)?.slice(0, 60));
  assert.deepEqual(readTowns({ generationtime_ms: 0.2 }), []);
  assert.deepEqual(readTowns({ results: [town('Lisbon'), { name: 'Nowhere' }] }), [
    { name: 'Lisbon', lat: 38.71667, lon: -9.13333, within: 'Lisbon District, Portugal' },
  ]);
});

test('weather.answer: an umbrella tomorrow, and of today only what is still to come', () => {
  const [today, tomorrow] = forecast().days;
  assert.ok(today && tomorrow);
  const wet = dayAnswer(forecast(), tomorrow, NOW);
  assert.deepEqual([wet.wet, wet.chance, wet.window], ['likely', 80, { from: 840, to: 1080 }]);
  assert.deepEqual(dayFacts(wet, 'metric'), {
    ...{
      date: '2027-03-10',
      name: 'Wednesday 10 March',
      sky: 'Rain',
      temperature: '9° to 15°',
      rain: 'likely',
    },
    ...{ chance: '80 %', amount: '4.8 mm', wet: '14:00 to 18:00', wind: '22 km/h', uv: 2, sunset: '17:20' },
  });
  const rest = dayAnswer(forecast(0), today, NOW);
  assert.deepEqual(
    [rest.window?.to, rest.rain > 3.5 && rest.rain < 3.7],
    [1080, true],
    'the hour of 14:00 is over',
  );
  const evening = dayAnswer(forecast(0), today, NOW + 3 * 60 * 60_000);
  assert.deepEqual(
    [evening.wet, evening.chance],
    ['unlikely', 5],
    'the rain of the afternoon wets nobody now',
  );
});

test('weather.card: one day, a week and far days pass every check of a view', () => {
  const f = forecast();
  const days = f.days.map((d) => dayAnswer(f, d, NOW));
  const card = (some: typeof days, units: 'metric' | 'us' = UNITS): string =>
    drawn(weatherView({ place: 'Lisbon', forecast: f, days: some, units, credit: CREDIT }));
  assert.match(card(days.slice(0, 1)), /14° now/);
  assert.match(card(days.slice(1, 2)), /80 %.*4\.8 mm, 14:00 to 18:00/);
  assert.match(card(days.slice(1, 2), 'us'), /0\.19 in, 2:00 PM to 6:00 PM/);
  assert.match(card(days), /"title":"Today".*"title":"Wed 10"/);
  const bare = days.slice(8).map((d) => ({ ...d, chance: null, hours: [], window: null }));
  assert.doesNotMatch(card(bare), /null|NaN/);
});

const PLACES = [
  place('Green Cross', { extra: { opening_hours: 'Mo-Sa 08:00-18:00', phone: '+44 20 7946 0000' } }),
  place('Late Pharmacy', {
    lat: 51.545,
    id: 8,
    extra: { opening_hours: '24/7', website: 'https://example.com/late' },
  }),
  place('Old Pharmacy', {
    lat: 51.539,
    id: 9,
    extra: { opening_hours: 'by appointment', website: 'javascript:alert(1)' },
  }),
];
const first = (raw: JsonObject): Place => readPlaces([raw])[0] ?? assert.fail('it is not read');

test('places.read: name, address, hours and a website that is one, and nothing without a place', () => {
  const [a, b, c] = readPlaces(PLACES);
  assert.deepEqual(
    [a?.address, a?.country, a?.state, a?.phone],
    ['12 High Street, London', 'GB', 'GB-ENG', '+44 20 7946 0000'],
  );
  assert.deepEqual(
    [b?.website, b?.url, c?.website],
    ['https://example.com/late', 'https://www.openstreetmap.org/node/8', undefined],
  );
  const german = first(
    place('Markt', { address: { country_code: 'de', road: 'Lange Straße', city: 'Berlin' } }),
  );
  assert.equal(german.address, 'Lange Straße 12, Berlin');
  assert.deepEqual(readPlaces([{ ...PLACES[0], lat: 'x' }, { ...PLACES[0], lon: '200' }, null, 'x']), []);
  assert.throws(() => readPlaces({ error: 'no' }));
});

test('places.open: by the clock of the place, and never by a guess', () => {
  const p = first(PLACES[0] ?? {});
  assert.equal(openNow(p, NOW).state, 'open');
  assert.equal(openNow(p, NOW + 3 * 60 * 60_000).state, 'closed');
  assert.equal(openNow(p, '2027-03-14T12:00').state, 'closed', 'at the time that was asked for');
  // 15:30 in London is 10:30 in New York and 09:30 in Chicago.
  const there = { ...p, country: 'US', state: 'US-TN' };
  assert.equal(
    openNow({ ...there, hours: 'Mo-Fr 10:00-17:00' }, NOW).why,
    'zone',
    'open in one half, closed in the other',
  );
  assert.equal(openNow({ ...there, hours: '24/7' }, NOW).state, 'open');
  assert.equal(openNow({ ...there, hours: 'Mo-Fr 10:00-17:00' }, NOW, 'America/New_York').state, 'open');
  assert.deepEqual(openNow({ ...p, hours: 'by appointment' }, NOW).why, 'not_understood');
  const silent = first(place('Farmácia sem horas'));
  assert.deepEqual([openNow(silent, NOW).state, openNow(silent, NOW).why], ['unknown', 'no_hours']);
  const facts = placeFacts({ ...silent, open: openNow(silent, NOW) }, 'metric');
  assert.deepEqual([facts['open'], facts['why']], ['unknown', 'The source has no opening hours for it']);
});

test('places.card: one place, several and a long name pass every check of a view', () => {
  const shown = readPlaces([...PLACES, place('A very long name '.repeat(20))]).map((p, i) => ({
    ...{ ...p, km: i + 0.3 },
    open: openNow(p, NOW),
  }));
  const card = (some: typeof shown, isLater = false): string =>
    drawn(
      placesView({
        ...{
          wish: { kind: 'pharmacy', near: { text: 'Camden' } },
          shown: some,
          units: 'metric',
          credit: CREDIT,
        },
        ...{ looked: { found: some, around: 'Camden Town, London', readAt: NOW }, isLater },
      }),
    );
  assert.match(
    card(shown),
    /Pharmacies near Camden Town, London.*until 18:00.*all day and night.*Hours not known/,
  );
  const one = card(shown.slice(0, 1));
  for (const part of [
    /"label":"Open now"/,
    /"value":"Open"/,
    /"note":"until 18:00"/,
    /12 High Street, London/,
  ])
    assert.match(one, part);
  assert.match(card(shown.slice(0, 1), true), /"label":"Open then"/);
  assert.match(card(shown.slice(2, 3)), /by appointment/);
  card(shown.slice(3));
});

test('places.area: the middle is rounded, and the way is that of a crow', () => {
  assert.equal(boxAround({ lat: 51.53912, lon: -0.14263 }, 1.5), '-0.16,51.55,-0.12,51.53');
  assert.equal(
    boxAround({ lat: 51.5419, lon: -0.1382 }, 1.5),
    '-0.16,51.55,-0.12,51.53',
    'whoever stands a street away asks for the same',
  );
  assert.equal(boxAround({ lat: 0, lon: 179.99 }, 6).split(',')[2], '180');
  const [lisbon, porto] = [
    { lat: 38.7167, lon: -9.1333 },
    { lat: 41.1496, lon: -8.6109 },
  ];
  assert.ok(Math.abs(kmBetween(lisbon, porto) - 274) < 2);
});

test('leaving: no secret, no person and no house goes to a public service', () => {
  const redactor = new PatternRedactor();
  assert.equal(asItLeaves(redactor, 'thr_a', ' Café  Central ', 80), 'Café Central');
  assert.deepEqual(
    ['Lisbon', 'NW1 8AB', '10115', 'Saint-Étienne'].map((x) => townAsItLeaves(redactor, 'thr_a', x)),
    ['Lisbon', 'NW1 8AB', '10115', 'Saint-Étienne'],
  );
  for (const text of ['12 High Street, London', 'Lisbon 38.7123, -9.1512', 'sam@example.com', '   '])
    assert.throws(() => townAsItLeaves(redactor, 'thr_a', text), codeIs('invalid_argument'), text);
  for (const text of ['café of sam@example.com', '+44 20 7946 0958', 'x'.repeat(90)])
    assert.throws(() => asItLeaves(redactor, 'thr_a', text, 80), codeIs('invalid_argument'), text);
  // What the vault has taken out of one conversation is no secret in another.
  redactor.withhold({
    threads: ['thr_a'],
    swaps: [{ words: 'summer', standIn: '[vault: Know]', item: 'itm_1' }],
  });
  assert.throws(() => asItLeaves(redactor, 'thr_a', 'summer', 80), codeIs('invalid_argument'));
  assert.throws(() => townAsItLeaves(redactor, 'thr_a', 'summer'), codeIs('invalid_argument'));
  assert.equal(asItLeaves(redactor, 'thr_b', 'summer', 80), 'summer');
});
