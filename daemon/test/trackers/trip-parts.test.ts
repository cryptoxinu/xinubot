import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { maybeBooking } from '../../src/connectors/shared/booking-words.ts';
import { namesDay, namesTime } from '../../src/memory/days-said.ts';
import { NONE } from '../../src/tools/labels.ts';
import { mayChange, registrable } from '../../src/trackers/domains.ts';
import { bookingExtractor } from '../../src/trackers/extractors/booking.ts';
import { closingOf, gapsAmong, gapsOf } from '../../src/trackers/gaps.ts';
import type { SourceItem } from '../../src/trackers/items.ts';
import { placeChange, sharesPlace } from '../../src/trackers/places.ts';
import { type Segment, maybeSameTrip, newTrip, tripsFor } from '../../src/trackers/segments.ts';
import { when } from './support/trips-lab.ts';

let n = 0;
const segment = (o: Partial<Segment> & Pick<Segment, 'kind'>): Segment => ({
  ...{
    id: `rec_${String((n += 1)).padStart(3, '0')}`,
    rev: 1,
    trip: 'Lisbon',
    provider: o.kind,
    reference: '',
    service: '',
  },
  ...{ start: null, end: null, startPlace: '', endPlace: '', hours: '', status: 'booked' },
  ...o,
});
const NY = 'America/New_York';
const [LIS, JFK] = ['Lisbon (LIS)', 'New York (JFK)'];
/** Over the night: the bed of the 6th is a seat. */
const there = segment({
  ...{ kind: 'flight', provider: 'Blue Air', service: 'BA 212', startPlace: JFK, endPlace: LIS },
  ...{ start: when('2027-05-06T21:30', NY), end: when('2027-05-07T09:20') },
});
const back = segment({
  ...{ kind: 'flight', provider: 'Blue Air', service: 'BA 213', startPlace: LIS, endPlace: JFK },
  ...{ start: when('2027-05-10T14:00'), end: when('2027-05-10T17:05', NY) },
});
const stay = (from: string, to: string, provider = 'Casa Verde'): Segment =>
  segment({
    kind: 'hotel',
    provider,
    start: when(`${from}T00:00`),
    end: when(`${to}T00:00`),
    startPlace: 'Lisbon',
  });
const car = (o: Partial<Segment> = {}): Segment =>
  segment({
    ...{ kind: 'car', provider: 'Sun Cars', startPlace: 'Lisbon Airport', hours: '08:00 - 20:00' },
    ...{ start: when('2027-05-07T11:00'), end: when('2027-05-10T10:00') },
    ...o,
  });
const problems = (all: Segment[]): string[] => gapsOf(all).map((g) => g.problem);

test('trips.zones: the nights are those of each place, over a flight at night, two zones and a change of the clocks', () => {
  assert.deepEqual(problems([there, stay('2027-05-07', '2027-05-10'), back]), []);
  assert.deepEqual(problems([there, stay('2027-05-08', '2027-05-10'), back]), [
    'No place to sleep in the night from 7 May to 8 May.',
  ]);
  // One who lands at three in the morning has slept nowhere, and one who lands at six has slept on the way.
  const lands = (time: string): Segment => ({ ...there, end: when(`2027-05-07T${time}`) });
  assert.deepEqual(problems([lands('03:00'), stay('2027-05-07', '2027-05-10'), back]), [
    'No place to sleep in the night from 6 May to 7 May.',
  ]);
  assert.deepEqual(problems([lands('06:00'), stay('2027-05-07', '2027-05-10'), back]), []);
  // In the night to the 28th of March an hour is missing in Lisbon.
  const spring = [
    { ...there, start: when('2027-03-26T21:30', NY), end: when('2027-03-27T08:20') },
    stay('2027-03-27', '2027-03-29'),
    { ...back, start: when('2027-03-29T14:00'), end: when('2027-03-29T17:05', NY) },
  ];
  assert.deepEqual(problems(spring), []);
  assert.deepEqual(problems([spring[0] as Segment, spring[2] as Segment]), [
    'No place to sleep for 2 nights, from 27 March to 29 March.',
  ]);
});

test('trips.gaps: a closed desk, a car that waits in vain, two things at once and what nobody has said', () => {
  const bed = stay('2027-05-07', '2027-05-10');
  assert.deepEqual(problems([there, bed, car(), back]), []);
  const late = { ...there, end: when('2027-05-07T21:15') };
  const [gap, ...more] = gapsOf([late, bed, car(), back]);
  assert.deepEqual(more, []);
  assert.equal(gap?.problem, 'Blue Air BA 212 lands at 21:15, and the desk of Sun Cars closes at 20:00.');
  assert.equal(gap.desk?.lands, '2027-05-07T20:15:00.000Z');
  assert.deepEqual(problems([{ ...there, end: when('2027-05-07T13:00') }, bed, car(), back]), [
    'Blue Air BA 212 lands at 13:00, after the pick-up at 11:00.',
  ]);
  // Another town has nothing to do with it.
  assert.deepEqual(problems([late, bed, car({ startPlace: 'Porto Airport' }), back]), []);
  assert.deepEqual(problems([there, bed, stay('2027-05-09', '2027-05-10', 'Hotel Sol'), back]), [
    'Two places to sleep in one night: Casa Verde and Hotel Sol.',
  ]);
  assert.deepEqual(problems([there, bed, car({ end: when('2027-05-10T15:00') }), back]), [
    'Blue Air BA 213 leaves at 14:00, before the car goes back at 15:00.',
  ]);
  assert.deepEqual(problems([there, bed, car({ end: null }), back]), [
    'Sun Cars: nobody has said when it goes back, on the clock of that place.',
  ]);
  assert.deepEqual(problems([late, bed, car({ status: 'cancelled' }), back]), []);
});

test('trips.zones: two stays over the date line are compared at one moment and not by their two calendars', () => {
  const [AKL, HNL] = ['Pacific/Auckland', 'Pacific/Honolulu'];
  const room = (provider: string, start: [string, string], end: [string, string]): Segment =>
    segment({ kind: 'hotel', provider, start: when(...start), end: when(...end) });
  const two = 'Two places to sleep in one night: Kauri House and Palm House.';
  const kauri = (out: string): Segment => room('Kauri House', ['2027-05-01T15:00', AKL], [out, AKL]);
  const palm = (from: string): Segment => room('Palm House', [from, HNL], ['2027-05-06T11:00', HNL]);
  // Out at six on the 3rd is still the 2nd in Honolulu, and the next room is taken that evening.
  assert.deepEqual(problems([kauri('2027-05-03T06:00'), palm('2027-05-02T21:00')]), []);
  assert.deepEqual(problems([kauri('2027-05-03T00:00'), palm('2027-05-02T00:00')]), []);
  // These really share a night, also where the two calendars show one date for the end and the beginning.
  assert.deepEqual(problems([kauri('2027-05-04T10:00'), palm('2027-05-02T21:00')]), [two]);
  assert.deepEqual(
    problems([
      room('Palm House', ['2027-05-01T15:00', HNL], ['2027-05-03T11:00', HNL]),
      room('Kauri House', ['2027-05-03T15:00', AKL], ['2027-05-06T11:00', AKL]),
    ]),
    ['Two places to sleep in one night: Palm House and Kauri House.'],
  );
});

test('trips.zones: a night that the calendar shows twice is two nights, and each of them needs a bed', () => {
  const [AKL, HNL] = ['Pacific/Auckland', 'Pacific/Honolulu'];
  const fly = (start: [string, string], end: [string, string]): Segment =>
    segment({ kind: 'flight', provider: 'Blue Air', start: when(...start), end: when(...end) });
  const room = (from: string, to: string, zone: string): Segment =>
    segment({ kind: 'hotel', start: when(`${from}T00:00`, zone), end: when(`${to}T00:00`, zone) });
  const whole = (beds: Segment[]): string[] =>
    problems([
      fly(['2027-05-07T08:00', 'Australia/Sydney'], ['2027-05-07T13:00', AKL]),
      // Out on the morning of the 11th, and in on the evening of the 10th.
      fly(['2027-05-11T09:00', AKL], ['2027-05-10T18:00', HNL]),
      fly(['2027-05-13T10:00', HNL], ['2027-05-13T18:00', 'America/Los_Angeles']),
      ...beds,
    ]);
  const [kauri, palm] = [room('2027-05-07', '2027-05-11', AKL), room('2027-05-10', '2027-05-13', HNL)];
  assert.deepEqual(whole([kauri, palm]), []);
  const missing = ['No place to sleep in the night from 10 May to 11 May.'];
  assert.deepEqual(whole([kauri, room('2027-05-11', '2027-05-13', HNL)]), missing);
  assert.deepEqual(whole([room('2027-05-07', '2027-05-10', AKL), palm]), missing);
  // The other way a date is left out, and no night of it is missing.
  assert.deepEqual(
    problems([
      fly(['2027-05-07T08:00', 'America/Los_Angeles'], ['2027-05-07T11:00', HNL]),
      room('2027-05-07', '2027-05-10', HNL),
      fly(['2027-05-10T10:00', HNL], ['2027-05-11T17:00', AKL]),
      room('2027-05-11', '2027-05-13', AKL),
      fly(['2027-05-13T10:00', AKL], ['2027-05-13T13:00', 'Australia/Sydney']),
    ]),
    [],
  );
});

test('trips.desk: closing follows the local clock through both clock changes and midnight', () => {
  const desk = (landing: string, pickup: string, hours = '08:00 - 20:00') => {
    const plane = { ...back, start: null, end: when(landing, NY) };
    const rental = car({ startPlace: JFK, start: when(pickup, NY), end: null, hours });
    return gapsOf([plane, rental])
      .filter((g) => g.desk !== undefined)
      .map((g) => g.problem);
  };
  assert.deepEqual(desk('2027-11-07T19:30', '2027-11-07T19:45'), []);
  assert.deepEqual(desk('2027-03-14T20:00', '2027-03-14T20:15'), [
    'Blue Air BA 213 lands at 20:00, and the desk of Sun Cars closes at 20:00.',
  ]);
  assert.deepEqual(desk('2027-03-14T04:15', '2027-03-13T23:30', '18:00 - 04:00'), [
    'Blue Air BA 213 lands at 04:15, and the desk of Sun Cars closes at 04:00.',
  ]);
});

test('trips.hours: the closing time of a desk is read when it is a time, and else nobody guesses', () => {
  for (const [text, closes] of [
    ['08:00 - 20:00', 20 * 60],
    ['Mon-Fri 8am to 8.30pm, Sat 9am-1pm', 20 * 60 + 30],
    ['7-23 Uhr', 23 * 60],
    ['06:00–01:00', 25 * 60],
    ['open day and night', null],
    ['call +1 202-555-0142', null],
  ] as const)
    assert.equal(closingOf(text), closes, text);
});

test('trips.places: a town is known in what stands around it, and two towns are two', () => {
  for (const [a, b, is] of [
    ['Lisbon (LIS)', 'Lisbon Airport, Terminal 1, Portugal', true],
    ['Casa Verde, Rua Augusta 12, 1100-053 Lisbon, Portugal', 'LISBON', true],
    ['York', 'New York', false],
    ['Porto, Portugal', 'Lisbon, Portugal', false],
    ['Terminal 1', 'Terminal 1', false],
    ['Singapore', 'Singapore', true],
  ] as const)
    assert.equal(sharesPlace(a, b), is, `${a} / ${b}`);
  for (const [a, b, is] of [
    ['Lissabon', 'Lisbon (LIS)', true],
    ['LIS', 'Lisboa, Portugal', true],
    ['Flughafen Köln/Bonn', 'Cologne', true],
    ['Aeropuerto de Málaga', 'MALAGA', true],
    ['München Hbf', 'Munich Airport, Terminal 2', true],
    ['Roma Termini', 'Rome, Italy', true],
    ['Cádiz', 'Cadiz', true],
    ['San José, Costa Rica', 'San Jose, CA', false],
    ['Santiago', 'Santiago de Compostela', false],
  ] as const)
    assert.equal(sharesPlace(a, b), is, `${a} / ${b}`);
  for (const [now, next, is] of [
    ['Lisbon Airport, Terminal 1', 'Flughafen Lissabon', 'keep'],
    ['Lissabon', 'Lisbon Airport', 'fill'],
    ['München Hbf', 'Munich Central Station', 'keep'],
    ['Lisbon, Portugal', 'Lissabon, Portugal', 'keep'],
    ['Lisbon', 'LIS', 'fill'],
    ['London (LHR)', 'LGW', 'move'],
    ['Lisbon Airport, Terminal 1', 'Flughafen Lissabon, Terminal 2', 'move'],
    ['Lissabon', 'Porto', 'move'],
  ] as const)
    assert.equal(placeChange(now, next), is, `${now} / ${next}`);
  const bed = stay('2027-05-07', '2027-05-10');
  assert.deepEqual(tripsFor({ ...bed, startPlace: 'Lissabon' }, [{ ...there, trip: 'One' }]), ['One']);
  assert.deepEqual(
    tripsFor(bed, [
      { ...there, trip: 'One' },
      { ...back, trip: 'one' },
    ]),
    ['one'],
  );
  assert.deepEqual(tripsFor(stay('2027-08-07', '2027-08-10'), [there]), []);
  assert.equal(newTrip(there, []), 'Lisbon, May 2027');
  assert.equal(newTrip(there, [segment({ kind: 'car', trip: 'lisbon, may 2027' })]), 'Lisbon, May 2027 (2)');
});

test('trips.maybe: two towns that nobody here knows stay two trips, and the later one says it in one line', () => {
  const room = (trip: string, startPlace: string, o: Partial<Segment> = {}): Segment => ({
    ...stay('2027-05-07', '2027-05-10'),
    ...{ trip, startPlace },
    ...o,
  });
  const first = room('Ghent', 'Ghent, Belgium');
  const second = room('Gand', 'Gand, Belgique');
  const all = [first, second];
  assert.equal(maybeSameTrip([first], all), null);
  assert.deepEqual(maybeSameTrip([second], all)?.other, [first]);
  const [line, ...more] = gapsAmong([second], all);
  assert.deepEqual([more, line?.date, line?.beside], [[], '7 May', [first.id]]);
  assert.match(line?.problem ?? '', /^There is another trip on these days/);
  for (const other of [
    // Towns that are known, another country, other days, another clock, and one that does not take place.
    room('Porto', 'Porto, Portugal'),
    room('Gand', 'Gand, France'),
    { ...second, ...{ start: when('2027-08-07T00:00'), end: when('2027-08-10T00:00') } },
    { ...second, ...{ start: when('2027-05-07T00:00', NY), end: when('2027-05-10T00:00', NY) } },
    { ...second, status: 'cancelled' as const },
  ]) {
    const known = other.trip === 'Porto' ? room('Lisbon', 'Lisbon') : first;
    const [older, later] = known.id < other.id ? [known, other] : [other, known];
    assert.equal(maybeSameTrip([later], [older, later]), null, `${other.startPlace} ${other.status}`);
  }
  // Whoever has put the parts of one booking into two trips knows why.
  const code = { reference: 'CV-1', provider: 'Casa Verde' };
  assert.equal(maybeSameTrip([{ ...second, ...code }], [{ ...first, ...code }, second]), null);
});

test('trips.domains: a name belongs to who registered it, as the list of public suffixes says', () => {
  for (const [host, own] of [
    ['mail.blueair.example', 'blueair.example'],
    ['news.airline.co.uk', 'airline.co.uk'],
    ['co.uk', null],
    ['shop.github.io', 'shop.github.io'],
    ['192.0.2.1', null],
  ] as const)
    assert.equal(registrable(host), own, host);
  for (const [from, first, listed, may] of [
    ['mail.airline.co.uk', 'airline.co.uk', [], true],
    ['other.co.uk', 'airline.co.uk', [], false],
    ['one.github.io', 'two.github.io', [], false],
    ['airline.example.evil.example', 'airline.example', [], false],
    ['desk.agency.example', 'airline.example', ['agency.example'], true],
    ['gmail.com', 'gmail.com', ['gmail.com'], false],
    ['yahoo.co.uk', 'yahoo.co.uk', [], false],
    [undefined, 'airline.example', [], false],
    ['airline.example', undefined, [], false],
  ] as const)
    assert.equal(mayChange(from, first, listed), may, `${from} for ${first}`);
});

test('trips.words: a mail is a candidate with a word of a booking in its subject and a day in its text', () => {
  for (const [subject, text, is] of [
    ['Your booking QX7K2M', 'We fly on 7 May 2027.', true],
    ['Buchungsbestätigung', 'Abflug am 07.05.2027', true],
    ['Your booking', 'Thank you for it.', false],
    ['Lunch', 'On 7 May 2027?', false],
    ['The volume of May', 'Until 2027-05-07', false],
  ] as const)
    assert.equal(maybeBooking(subject, text), is, subject);
});

test('trips.days: a day and an hour count when the text names them, in the forms of several countries', () => {
  const FROM = '2026-12-26';
  for (const text of [
    '2027-05-07',
    '2027/05/07',
    '2027.5.7',
    '07/05/2027',
    '05/07/2027',
    '7.5.2027',
    '7 May',
    'May 7th, 2027',
    '7. Mai 2027',
    '7 de mayo de 2027',
  ])
    assert.equal(namesDay(`It is on ${text}.`, '2027-05-07', FROM), true, text);
  for (const text of [
    '17 May 2027',
    '7 May 2026',
    '7 June 2027',
    '2027-05-08',
    '2027/05.07',
    '2027.5/7',
    '7 Mayor Street',
    'seven days in May',
  ])
    assert.equal(namesDay(`It is on ${text}.`, '2027-05-07', FROM), false, text);
  for (const [text, time, is] of [
    ['at 21:15', '21:15', true],
    ['at 9:15 pm', '21:15', true],
    ['at 9:15 pm', '09:15', false],
    ['um 21.15 Uhr', '21:15', true],
    ['11 am', '11:00', true],
    ['at noon', '12:00', true],
    ['121:15', '21:15', false],
  ] as const)
    assert.equal(namesTime(text, time), is, `${text} as ${time}`);
});

test('trips.reader: nothing gets into a row that the mail does not say in just these words', () => {
  const text = `Subject: Your rental

Sun Cars confirms the car SC9921 for you: from 7 May 2027 at 11:00, Lisbon Airport, until 10 May 2027 at 10:00.
The desk is open 08:00 - 20:00. A van SC99210 is cancelled for somebody else.`;
  const item: SourceItem = {
    ...{ kind: 'mail', ref: 'r', accountId: 'a', at: 0, text, content: '', labels: NONE, subject: '' },
    ...{ people: [{ address: 'x@suncars.example', name: 'Sun Cars Team' }], link: '', sender: '' },
    ...{ isAutomatic: true, isAnswered: false },
  };
  const good: JsonObject = {
    ...{ kind: 'car', provider: 'Sun Cars', reference: 'SC9921', service: null, cancelled: false },
    ...{
      start_day: '2027-05-07',
      start_time: '11:00',
      start_zone: 'Europe/Lisbon',
      start_place: 'Lisbon Airport',
    },
    ...{ end_day: '2027-05-10', end_time: '10:00', end_zone: 'Europe/Lisbon', end_place: 'Lisbon Airport' },
    hours: '08:00 - 20:00',
  };
  const read = (o: JsonObject) =>
    bookingExtractor.validate({ parts: [{ ...good, ...o }] }, item, { day: '2026-12-26' })?.[0];
  assert.deepEqual(read({}), {
    ...{ kind: 'car', provider: 'Sun Cars', reference: 'SC9921', service: null, isCancelled: false },
    ...{ start: when('2027-05-07T11:00'), end: when('2027-05-10T10:00') },
    ...{ startPlace: 'Lisbon Airport', endPlace: null, hours: '08:00 - 20:00' },
  });
  assert.equal(read({ provider: 'Moon Cars' }), undefined);
  for (const [o, field] of [
    [{ reference: 'SC992' }, 'reference'],
    [{ reference: 'confirms' }, 'reference'],
    [{ start_day: '2027-05-08' }, 'start'],
    [{ start_time: '12:00' }, 'start'],
    [{ start_zone: 'Lisbon' }, 'start'],
    [{ start_zone: null }, 'start'],
    [{ start_place: 'Porto Airport' }, 'startPlace'],
    [{ hours: 'always' }, 'hours'],
    // The end before the start is none.
    [{ end_day: '2027-05-07', end_time: '10:00' }, 'end'],
  ] as const)
    assert.equal((read(o) as unknown as JsonObject)[field], null, JSON.stringify(o));
  for (const bad of [
    { parts: [{ ...good, more: 1 }] },
    { parts: 'none' },
    { parts: [], more: 1 },
    { parts: [{ ...good, cancelled: 'no' }] },
  ] as JsonObject[])
    assert.equal(bookingExtractor.validate(bad, item, { day: '2026-12-26' }), null);
});
