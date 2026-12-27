import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { NONE } from '../../src/tools/labels.ts';
import { saysCancelled } from '../../src/trackers/called-off.ts';
import { type Booked, bookingExtractor } from '../../src/trackers/extractors/booking.ts';
import type { SourceItem } from '../../src/trackers/items.ts';
import { clockAt } from '../../src/trackers/towns.ts';
import { AIR, HOTEL, flight, hotel, part, tripsLab, when } from './support/trips-lab.ts';

// What a model says of a booking and code cannot find to be so is in no row until the owner has said yes.

const itemOf = (text: string, more: Partial<SourceItem> = {}): SourceItem => ({
  ...{ kind: 'mail', ref: 'r', accountId: 'a', at: 0, text, content: '', labels: NONE, subject: '' },
  ...{ people: [], link: '', sender: '', isAutomatic: true, isAnswered: false },
  ...more,
});
const NOTHING: JsonObject = {
  ...{ provider: 'Rail', reference: 'RT55X', service: null, hours: null, cancelled: false },
  ...{ start_day: null, start_time: null, start_zone: null, start_place: null },
  ...{ end_day: null, end_time: null, end_zone: null, end_place: null },
};
const read = (item: SourceItem, o: JsonObject): Booked =>
  bookingExtractor.validate({ parts: [{ ...NOTHING, ...o }] }, item, { day: '2026-12-26' })?.[0] ??
  assert.fail('no part');

test('trips.clock: a time has the clock of its place, and one that the place cannot have waits for the owner', () => {
  const LOCAL = '2027-05-07T11:00';
  for (const [place, zone, is, own] of [
    ['Lisbon Airport', 'Europe/Lisbon', 'yes'],
    ['Lissabon', 'Europe/Lisbon', 'yes'],
    ['Gate 4 (LIS)', 'Europe/Lisbon', 'yes'],
    // One hour on two names.
    ['Lisbon', 'Europe/London', 'yes'],
    ['Lisbon Airport', 'Asia/Tokyo', 'no', 'Europe/Lisbon'],
    ['Lisbon, Portugal', 'Asia/Tokyo', 'no', 'Europe/Lisbon'],
    ['Casa Azul, Vila Nova, Portugal', 'Europe/Lisbon', 'yes'],
    ['Casa Azul, Vila Nova, Portugal', 'America/New_York', 'no', null],
    ['12 Main St, Springfield, IL 62701', 'America/Chicago', 'yes'],
    ['12 Main St, Springfield, IL 62701', 'America/Los_Angeles', 'no', 'America/Chicago'],
    ['Nueva York', 'America/New_York', 'yes'],
    ['München Hbf', 'Europe/Berlin', 'yes'],
    ['São Paulo', 'America/Sao_Paulo', 'yes'],
    ['Santiago de Compostela', 'Europe/Madrid', 'yes'],
    ['Vila Nova', 'Europe/Lisbon', 'unknown'],
    [null, 'Europe/Lisbon', 'unknown'],
  ] as const) {
    const clock = clockAt(place, when(LOCAL, zone));
    assert.equal(clock.is, is, `${place} ${zone}`);
    if (clock.is === 'no') assert.equal(clock.own?.timeZone ?? null, own, `${place} ${zone}`);
  }

  const text = 'Rail RT55X, on 7 May 2027 at 11:00 from Lisbon Airport, a stay at Vila Nova.';
  const at = { kind: 'other', start_day: '2027-05-07', start_time: '11:00' };
  const tokyo = read(itemOf(text), { ...at, start_zone: 'Asia/Tokyo', start_place: 'Lisbon Airport' });
  assert.deepEqual([tokyo.start, tokyo.unsure], [null, { start: when(LOCAL) }]);
  const lisbon = read(itemOf(text), { ...at, start_zone: 'Europe/Lisbon', start_place: 'Lisbon Airport' });
  assert.deepEqual([lisbon.start, 'unsure' in lisbon], [when(LOCAL), false]);
  // A small place is believed when something else in the mail speaks for its clock.
  const near = read(itemOf(text), { ...at, start_zone: 'Europe/Lisbon', start_place: 'Vila Nova' });
  assert.deepEqual(near.start, when(LOCAL));
  const small = 'Rail RT55X, on 7 May 2027 at 11:00 from Vila Nova.';
  const alone = read(itemOf(small), { ...at, start_zone: 'Asia/Tokyo', start_place: 'Vila Nova' });
  assert.deepEqual([alone.start, alone.unsure], [null, { start: when(LOCAL, 'Asia/Tokyo') }]);
});

test('trips.off: only what says that it is off cancels a booking, and no line about what that would cost', () => {
  for (const [text, is] of [
    ['Subject: Your booking\n\nYour flight BA 212 has been cancelled.', true],
    ['Subject: Cancellation confirmation RT55X\n\nThank you.', true],
    ['Subject: Booking RT55X\n\nStatus: Cancelled', true],
    ['Subject: Ihre Buchung\n\nIhr Zug wurde storniert. Wenn Sie Fragen haben, rufen Sie an.', true],
    ['Subject: Stornierungsbestätigung', true],
    ['Subject: Su reserva\n\nSu vuelo ha sido cancelado.', true],
    ['Subject: Votre billet\n\nVotre train est annulé.', true],
    ['Subject: Your booking\n\nCancellation policy: see terms.', false],
    ['Subject: Your booking\n\nCancellation: free until 5 May.', false],
    ['Subject: Your booking\n\nIt can be cancelled up to a day before.', false],
    ['Subject: Your booking\n\nThis ticket may be changed or\ncancelled at the desk.', false],
    ['Subject: Your booking\n\nIf your flight is cancelled, we pay you back.', false],
    ['Subject: Your booking\n\nCancelled bookings are paid back in ten days.', false],
    ['Subject: Ihre Buchung\n\nSie kann bis zum 5. Mai kostenlos storniert werden.', false],
    ['Subject: Ihre Buchung\n\nStornierungsbedingungen: siehe unten.', false],
    ['Subject: Su reserva\n\nPuede ser cancelada sin gastos.', false],
    ['Subject: Your booking\n\nYour booking is confirmed.', false],
  ] as const)
    assert.equal(saysCancelled({ text }), is, text);

  // Of a file its title and its status count, and never its terms.
  const own = 'Subject: Your booking\n\nSee the file.';
  const of = (file: string): boolean => saysCancelled({ own, text: `${own}\n\n${file}`, files: [file] });
  assert.equal(of('Cancellation confirmation\nRail\nRT55X'), true);
  assert.equal(of('Rail\nTicket\nRT55X\nBooking status: Cancelled\nLisbon'), true);
  assert.equal(of('Rail\nTicket\nRT55X\nStatus\nCancelled\nLisbon'), true);
  assert.equal(of('Rail\nTicket\nRT55X\nStatus: confirmed\nA train that was cancelled is paid back.'), false);
  assert.equal(of('Rail\nTicket\nRT55X\nFare terms\nThe fare was cancelled and refunded in part.'), false);

  const policy = itemOf('Rail RT55X.\nCancellation policy: see terms');
  const said = read(policy, { kind: 'other', cancelled: true });
  assert.deepEqual([said.isCancelled, said.unsure], [false, { isCancelled: true }]);
});

test('trips.asked: what nothing speaks for is one question, and the row has it once the owner said yes', async (t) => {
  await t.test('an hour on a clock that nobody can prove', async () => {
    const x = await tripsLab(t);
    const { start: _, ...rest } = flight();
    void _;
    const from = when('2027-05-06T21:30', 'America/New_York');
    const out = x.mail([{ ...rest, start: null, unsure: { start: from } }], AIR);
    const { id, start, trip } = x.segment('flight');
    assert.deepEqual([start, trip, out.records.map((r) => r.change)], [null, 'Lisbon, May 2027', ['added']]);
    const [ask, ...more] = x.proposals();
    assert.deepEqual([out.proposals, more], [[ask?.id], []]);
    assert.match(ask?.diff ?? '', /start[\s\S]*21:30/);
    await x.accept(ask?.id ?? '');
    assert.deepEqual(x.segment('flight').start, from);
    // The next mail of the same hour asks nothing.
    x.mail([{ ...rest, start: null, unsure: { start: from }, hours: null }], AIR, { ago: 60_000 });
    assert.deepEqual([x.proposals().length, x.segment('flight').id], [0, id]);
  });
  await t.test('a cancellation that the model alone says', async () => {
    const x = await tripsLab(t);
    x.mail([hotel()], HOTEL);
    const out = x.mail([hotel({ unsure: { isCancelled: true } })], HOTEL);
    assert.equal(x.segment('hotel').status, 'booked');
    const [ask, ...more] = x.proposals();
    assert.deepEqual([out.proposals, more], [[ask?.id], []]);
    await x.accept(ask?.id ?? '');
    assert.equal(x.segment('hotel').status, 'cancelled');
  });
});

test('trips.legs: two trains without a number under one code are two rows, and a later mail changes the right one', async (t) => {
  const leg = (to: string, from: string, until: string, o: Partial<Booked> = {}): Booked =>
    part({
      ...{ kind: 'other', provider: 'Rail', reference: 'RT55X', startPlace: 'Lisbon', endPlace: to },
      ...{ start: when(from), end: when(until) },
      ...o,
    });
  const porto = leg('Porto', '2027-05-07T09:00', '2027-05-07T12:00');
  const faro = leg('Faro', '2027-05-09T09:00', '2027-05-09T12:30');
  const legs = (x: Awaited<ReturnType<typeof tripsLab>>) =>
    x
      .segments()
      .map((s) => [s.endPlace, s.start?.local])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const both = [
    ['Porto', '2027-05-07T09:00'],
    ['Faro', '2027-05-09T09:00'],
  ];
  const FROM = 'rail.example';
  await t.test('in one mail, and in two', async () => {
    const [one, two] = [await tripsLab(t), await tripsLab(t)];
    assert.deepEqual(one.mail([porto, faro], FROM).leftOut, []);
    two.mail([porto], FROM);
    two.mail([faro], FROM);
    for (const x of [one, two]) {
      assert.deepEqual(legs(x), both);
      assert.deepEqual(x.proposals(), []);
      // Another hour of the second one reaches the second one.
      const local = '2027-05-09T10:15';
      assert.deepEqual(
        x.mail([{ ...faro, start: when(local) }], FROM).records.map((r) => r.change),
        ['changed'],
      );
      assert.deepEqual(legs(x), [both[0], ['Faro', local]]);
    }
  });
  await t.test('the same way on another day is asked, as it can be one that was moved', async () => {
    const x = await tripsLab(t);
    x.mail([porto], FROM);
    const again = leg('Porto', '2027-05-12T09:00', '2027-05-12T12:00');
    const out = x.mail([again], FROM);
    assert.deepEqual([legs(x), out.proposals.length], [[both[0]], 1]);
    // One mail that names both days means two trains.
    const y = await tripsLab(t);
    assert.deepEqual(y.mail([porto, again], FROM).leftOut, []);
    assert.deepEqual(legs(y), [both[0], ['Porto', '2027-05-12T09:00']]);
  });
});
