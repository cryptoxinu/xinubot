import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NONE } from '../../src/tools/labels.ts';
import { bookingExtractor } from '../../src/trackers/extractors/booking.ts';
import type { SourceItem } from '../../src/trackers/items.ts';
import { momentOf } from '../../src/trackers/values.ts';
import { booking, tripsDaemon } from '../support/trips-daemon.ts';

const HOUR = 60 * 60_000;
const rental = {
  kind: 'car',
  provider: 'Sun Cars',
  reference: 'SC9921',
  startPlace: 'Lisbon Airport',
} as const;

test('trips.reader: a car can come back to the same desk only when the mail says so', () => {
  const part = {
    ...{ kind: 'car', provider: 'Sun Cars', reference: 'SC9921', service: null, cancelled: false },
    ...{ start_day: null, start_time: null, start_zone: null, start_place: 'Lisbon Airport' },
    ...{ end_day: '2027-05-10', end_time: '10:00', end_zone: 'Europe/Lisbon', end_place: 'Lisbon Airport' },
    hours: null,
  };
  const read = (places: string) => {
    const item: SourceItem = {
      ...{ kind: 'mail', ref: 'r', accountId: 'a', at: 0, content: '', labels: NONE, subject: '' },
      ...{ text: `Sun Cars SC9921, 7 to 10 May 2027\n${places}`, people: [], link: '', sender: '' },
      ...{ isAutomatic: true, isAnswered: false },
    };
    return bookingExtractor.validate({ parts: [part] }, item, { day: '2026-12-26' })?.[0]?.endPlace;
  };
  assert.equal(read('Pick-up: Lisbon Airport. Return at 10:00.'), null);
  assert.equal(
    read('Pick-up: Lisbon Airport. Return at 10:00. The Lisbon Airport desk opens at 08:00.'),
    null,
  );
  assert.equal(read('Pick-up: Lisbon Airport. Return: LISBON Airport.'), rental.startPlace);
  assert.equal(read('Pick-up: Lisbon Airport. Return changed to Lisbon Airport.'), rental.startPlace);
  assert.equal(read('Pick-up and return: Lisbon Airport.'), rental.startPlace);
  assert.equal(read('Pick-up: Lisbon Airport. Return the car to Lisbon Airport.'), rental.startPlace);
  assert.equal(read('Pick-up: Lisbon Airport. Drop off your vehicle at Lisbon Airport.'), rental.startPlace);
  assert.equal(read('Pick-up: Lisbon Airport. Do not return the car to Lisbon Airport.'), null);
  assert.equal(read('Pick-up: Lisbon Airport. Return the car to Porto. Lisbon Airport desk closed.'), null);
  assert.equal(read('Pick-up: Lisbon Airport. Return to the pick-up location.'), rental.startPlace);
  assert.equal(read('Pick-up: Lisbon Airport\nDrop-off: same as pickup.'), rental.startPlace);
  assert.equal(read('Pick-up: Lisbon Airport. Return the car to the pick-up location.'), rental.startPlace);
  assert.equal(
    read('Pick-up: Lisbon Airport\nDrop off your rental vehicle at the pickup desk.'),
    rental.startPlace,
  );
  assert.equal(read('Pick-up: Lisbon Airport. Do not return the car to the pick-up location.'), null);
  assert.equal(read('Pick-up: Lisbon Airport. Return the car to the pick-up location or Porto.'), null);
  assert.equal(read('Pick-up: Lisbon Airport. Return the car at the pick-up time.'), null);
});

test('reminders.return: a rental changed from Porto to the pick-up desk goes back to Lisbon', async (t) => {
  const x = await tripsDaemon(t);
  const start = x.at(60);
  const end = x.at(100);
  const car = { ...rental, start, end };
  const desk = 'desk@suncars.example';
  const porto = 'Porto Airport, Terminal 1';
  x.comes(booking({ ...car, endPlace: porto }, desk));
  await x.looked();
  const [original] = await x.rowsOf();
  assert.ok(original);
  assert.equal(original.data['end_place'], porto);

  // Neither an omitted return nor a shorter mention of the town takes away the terminal.
  for (const update of [car, { ...car, endPlace: 'Porto' }]) {
    x.comes(booking(update, desk));
    await x.looked();
    assert.deepEqual(
      (await x.rowsOf()).map((r) => [r.id, r.data['end_place'], r.data['status']]),
      [[original.id, porto, 'booked']],
    );
  }

  x.comes(booking({ ...car, endPlace: car.startPlace }, desk));
  await x.looked();
  assert.equal(x.asked.length, 4);
  assert.deepEqual(
    (await x.rowsOf()).map(({ id, data }) => [id, data['start_place'], data['end_place'], data['status']]),
    [[original.id, car.startPlace, car.startPlace, 'changed']],
  );
  assert.deepEqual(
    x.trips().flatMap((c) => c.segments.map((s) => [s.recordId, s.startPlace, s.endPlace, s.status])),
    [[original.id, car.startPlace, car.startPlace, 'changed']],
  );

  await x.to(momentOf(start) - 24 * HOUR);
  await x.hasTold(1);
  await x.to(momentOf(end) - 3 * HOUR);
  await x.hasTold(2);
  const reminder = x.told().at(-1);
  assert.match(reminder?.title ?? '', /^Your rented car goes back on /);
  assert.match(reminder?.summary ?? '', /^Sun Cars, Lisbon Airport\./);
  assert.doesNotMatch(reminder?.summary ?? '', /Porto/);
});
