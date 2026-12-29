import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { saidEvents } from '../../src/connectors/dav/events.ts';
import { DocFault } from '../../src/documents/limits.ts';
import { Package } from '../../src/documents/package.ts';
import { passLines } from '../../src/documents/pass.ts';
import { NONE } from '../../src/tools/labels.ts';
import { type Booked, bookingExtractor } from '../../src/trackers/extractors/booking.ts';
import type { SourceItem } from '../../src/trackers/items.ts';
import type { When } from '../../src/trackers/segments.ts';
import { type ToldWords, minuteOf, wordsOfEvents, wordsOfPass } from '../../src/trackers/told-times.ts';
import { makeWord, para, table } from '../fixtures/workbooks/docs.ts';
import { type Part, writeZip } from '../fixtures/workbooks/zip.ts';
import { Eyes } from '../pictures/support/eyes.ts';
import type { MailFile } from '../support/fake-mail/box.ts';
import { type Told, type TripsDaemon, tripsDaemon } from '../support/trips-daemon.ts';

// A booking in a file for the calendar, in a pass of the Wallet and in a Word file. The first two tell a moment by any clock.

const calendar = (events: readonly (readonly string[])[], more: readonly string[] = []): string =>
  [
    ...['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Invented//EN', ...more],
    ...events.flatMap((lines, i) => ['BEGIN:VEVENT', `UID:${i}@rail.example`, ...lines, 'END:VEVENT']),
    ...['END:VCALENDAR', ''],
  ].join('\r\n');
const told = (events: readonly (readonly string[])[], more: readonly string[] = []): ToldWords =>
  wordsOfEvents(saidEvents(calendar(events, more), 10));
const minute = (iso: string): number => minuteOf(Date.parse(iso));

const pass = (body: JsonObject, more: Part[] = []): Buffer =>
  writeZip([
    ['pass.json', JSON.stringify(body)],
    ['manifest.json', '{}'],
    ['signature', 'none'],
    ['icon.png', 'no picture'],
    ...more,
  ]);
const linesOf = async (body: JsonObject, more: Part[] = []): Promise<ToldWords> =>
  wordsOfPass(await passLines(await Package.open(pass(body, more))));

const NULLS: JsonObject = {
  ...{ provider: 'Blue Air', reference: null, service: null, hours: null, cancelled: false },
  ...{ start_day: null, start_time: null, start_zone: null, start_place: null },
  ...{ end_day: null, end_time: null, end_zone: null, end_place: null },
};
const read = (w: ToldWords, o: JsonObject): Booked => {
  const item: SourceItem = {
    ...{ kind: 'mail', ref: 'r', accountId: 'a', at: 0, content: '', labels: NONE, subject: '' },
    ...{ text: `Blue Air\n\n${w.text}`, own: 'Blue Air', files: [w.text], times: w.times },
    ...{ people: [], link: '', sender: '', isAutomatic: true, isAnswered: false },
  };
  const raw = { parts: [{ ...NULLS, kind: 'flight', ...o }] };
  return bookingExtractor.validate(raw, item, { day: '2026-12-26' })?.[0] ?? assert.fail('no part');
};

test('trips.calendar_file: each time of an event says whose clock it is on, and one that comes again is no booking', () => {
  const utc = told([
    [
      ...['SUMMARY:Flight BA 212', 'LOCATION:New York (JFK)\\, Terminal 7', 'DESCRIPTION:Booking QX7K2M'],
      ...['DTSTART:20270507T013000Z', 'DTEND:20270507T082000Z'],
    ],
  ]);
  assert.deepEqual(utc.text.split('\n'), [
    ...['Event: Flight BA 212', 'Place: New York (JFK), Terminal 7'],
    ...['Begins: 2027-05-07 at 01:30, by UTC', 'Ends: 2027-05-07 at 08:20, by UTC', 'Booking QX7K2M'],
  ]);
  assert.deepEqual(
    utc.times.map((x) => x.minute),
    [minute('2027-05-07T01:30Z'), minute('2027-05-07T08:20Z')],
  );
  const berlin = told([['SUMMARY:Train', 'DTSTART;TZID=Europe/Berlin:20270507T100000', 'DURATION:PT2H']]);
  assert.deepEqual(berlin.text.split('\n').slice(1), [
    'Begins: 2027-05-07 at 10:00, on the clock of Europe/Berlin',
    'Ends: 2027-05-07 at 12:00, on the clock of Europe/Berlin',
  ]);
  assert.equal(berlin.times[0]?.minute, minute('2027-05-07T08:00Z'));
  // Without a zone it is the clock of the place, also where only one of the two has none.
  const plain = told([['SUMMARY:Tour', 'DTSTART:20270507T100000', 'DTEND:20270507T120000Z']]);
  assert.deepEqual(plain.text.split('\n').slice(1), [
    'Begins: 2027-05-07 at 10:00',
    'Ends: 2027-05-07 at 12:00, by UTC',
  ]);
  assert.equal(plain.times.length, 1);
  const days = told([['SUMMARY:Stay', 'DTSTART;VALUE=DATE:20270507', 'DTEND;VALUE=DATE:20270510']]);
  assert.deepEqual(
    [days.text.split('\n').slice(1), days.times],
    [['Begins: 2027-05-07', 'Ends: 2027-05-10'], []],
  );
  for (const off of [
    told([['SUMMARY:Tour', 'DTSTART:20270507T100000', 'STATUS:CANCELLED']]),
    told([['SUMMARY:Tour', 'DTSTART:20270507T100000']], ['METHOD:CANCEL']),
  ])
    assert.match(off.text, /^Status: cancelled$/m);
  assert.equal(told([['SUMMARY:Gym', 'DTSTART:20270507T100000Z', 'RRULE:FREQ=WEEKLY']]).text, '');
  for (const broken of ['no calendar', calendar([['SUMMARY:x', 'DTSTART:soon']]), calendar([['SUMMARY:x']])])
    assert.throws(() => saidEvents(broken, 10));
});

test('trips.told_times: an hour by another clock counts only as that very moment at the place', () => {
  const w = told([
    [
      'SUMMARY:Flight BA 212',
      'LOCATION:New York (JFK)',
      'DTSTART:20270507T013000Z',
      'DTEND:20270507T082000Z',
    ],
  ]);
  const start = (day: string, time: string, zone: string, place: string | null = 'New York (JFK)') => {
    const { start: is, unsure } = read(w, {
      ...{ start_day: day, start_time: time, start_zone: zone, start_place: place },
    });
    return [is, unsure?.start ?? null];
  };
  const right = { local: '2027-05-06T21:30', timeZone: 'America/New_York' };
  assert.deepEqual(start('2027-05-06', '21:30', 'America/New_York'), [right, null]);
  // Copied as it stands there, it would be four hours off.
  assert.deepEqual(start('2027-05-07', '01:30', 'America/New_York'), [null, null]);
  assert.deepEqual(start('2027-05-06', '20:30', 'America/New_York'), [null, null]);
  // The moment is right and the place has another clock: code turns it.
  assert.deepEqual(start('2027-05-07', '01:30', 'UTC'), [right, null]);
  // Nobody knows the place, so the clock is a question.
  assert.deepEqual(start('2027-05-07', '02:30', 'Europe/Lisbon', null), [
    null,
    { local: '2027-05-07T02:30', timeZone: 'Europe/Lisbon' },
  ]);
});

test('trips.pass: the text of a pass is read, and never its pictures, its codes or the service that it names', async () => {
  const w = await linesOf(
    {
      ...{
        organizationName: 'Blue Air',
        description: 'Boarding pass',
        relevantDate: '2027-05-06T21:30-04:00',
      },
      ...{
        webServiceURL: 'https://passes.example/v1',
        authenticationToken: 'an invented one',
        serialNumber: 'S1',
      },
      barcodes: [{ message: 'M1DOE/SAM', format: 'PKBarcodeFormatAztec' }],
      boardingPass: {
        transitType: 'PKTransitTypeAir',
        headerFields: [{ key: 'gate', label: 'gate_label', value: 'B 4' }],
        primaryFields: [{ key: 'from', label: 'NEW YORK', value: 'JFK' }],
        auxiliaryFields: [{ key: 'departureTime', value: '2027-05-06T21:30' }],
        backFields: [{ key: 'ref', label: 'Booking', value: 'QX7K2M' }],
        semantics: { departureAirportCode: 'JFK' },
      },
    },
    [
      ['de.lproj/pass.strings', '"gate_label" = "Flugsteig";'],
      ['en.lproj/pass.strings', Buffer.from('\ufeff"gate_label" = "Gate \\"now\\"";', 'utf16le')],
    ],
  );
  assert.deepEqual(w.text.split('\n'), [
    ...['Issued by: Blue Air', 'About: Boarding pass'],
    'Time: 2027-05-06 at 21:30, on a clock 4 hours behind UTC',
    ...['Kind: flight', 'Gate "now": B 4', 'NEW YORK: JFK', 'departure time: 2027-05-06 at 21:30'],
    ...['Booking: QX7K2M', 'departure airport code: JFK'],
  ]);
  assert.deepEqual(
    w.times.map((x) => x.minute),
    [minute('2027-05-07T01:30Z')],
  );
  assert.match((await linesOf({ organizationName: 'Blue Air', voided: true })).text, /not valid any more/);

  const refused = async (bytes: Buffer, code: string): Promise<void> =>
    assert.rejects(
      async () => passLines(await Package.open(bytes)),
      (e) => e instanceof DocFault && e.code === code,
      code,
    );
  await refused(writeZip([['pass.json', '[]']]), 'invalid_file');
  await refused(writeZip([['pass.json', '{"a":']]), 'invalid_file');
  // The limits of every package, and one of its own for the text.
  await refused(writeZip([['pass.json', Buffer.alloc(3 * 1024 * 1024, 0x20)]]), 'too_large');
  await refused(writeZip([['pass.json', Buffer.alloc(1024 * 1024 + 1, 0x20)]]), 'too_large');
});

const AIR = 'Blue Air <booking@mail.blueair.example>';
const file = (name: string, type: string, data: string | Buffer): MailFile => ({
  ...{ name, type, data: Buffer.from(data) },
});
const at = ({ local }: When): string => local;
const flightOf = (x: TripsDaemon, day: number, reference: string, service: string) => {
  const [from, to] = [x.on(day, '21:30', 'America/New_York'), x.on(day + 1, '09:20')];
  const utc = ({ local, timeZone }: typeof from): string =>
    `${Temporal.PlainDateTime.from(local)
      .toZonedDateTime(timeZone)
      .toInstant()
      .toString({ smallestUnit: 'second' })
      .replaceAll(/[-:]/g, '')}`;
  const part: Told = {
    ...{ kind: 'flight', provider: 'Blue Air', reference, service },
    ...{ start_day: from.local.slice(0, 10), start_time: '21:30', start_zone: from.timeZone },
    ...{ end_day: to.local.slice(0, 10), end_time: '09:20', end_zone: to.timeZone },
    ...{ start_place: 'New York (JFK)', end_place: 'Lisbon (LIS)' },
  };
  return { from, to, part, utc, reference, service };
};

test('daemon.trips_in_packed_files: a calendar file, a pass and a Word file become rows, and a broken one is told', async (t) => {
  const x = await tripsDaemon(t, { eyes: new Eyes() });
  const [first, second, third] = [
    flightOf(x, 5, 'QX7K2M', 'BA 212'),
    flightOf(x, 20, 'ZR4T9P', 'BA 900'),
    flightOf(x, 35, 'WW3K8L', 'BA 77'),
  ];
  const all = [first, second, third];
  x.readsAs((asked) => all.filter((f) => asked.includes(f.reference)).map((f) => f.part));
  const ics = (more: string[] = []): MailFile =>
    file(
      ...(['trip.ics', 'text/calendar'] as const),
      calendar([
        [
          ...[`SUMMARY:Blue Air ${first.service}`, 'LOCATION:New York (JFK)', ...more],
          `DESCRIPTION:Booking ${first.reference} to Lisbon (LIS)`,
          ...[`DTSTART:${first.utc(first.from)}`, `DTEND:${first.utc(first.to)}`],
        ],
      ]),
    );
  const wallet = pass({
    ...{ organizationName: 'Blue Air', webServiceURL: 'https://passes.example/v1' },
    boardingPass: {
      transitType: 'PKTransitTypeAir',
      primaryFields: [
        { key: 'from', label: 'From', value: 'New York (JFK)' },
        { key: 'to', label: 'To', value: 'Lisbon (LIS)' },
      ],
      secondaryFields: [
        { key: 'departs', label: 'Departs', value: at(second.from) },
        { key: 'arrives', label: 'Arrives', value: at(second.to) },
        { key: 'flight', label: 'Flight', value: second.service },
        { key: 'ref', label: 'Booking', value: second.reference },
      ],
    },
  });
  const letter = makeWord({
    body:
      para('Blue Air') +
      table([
        ['Booking', third.reference],
        ['Flight', third.service],
        ['Departs', `${third.from.local.replace('T', ' at ')}, New York (JFK)`],
        ['Arrives', `${third.to.local.replace('T', ' at ')}, Lisbon (LIS)`],
      ]),
  });
  const sends = (f: MailFile, text = 'Your ticket is in the file.') =>
    x.mail({ from: AIR, subject: 'Your booking', text, files: [f] });
  sends(ics());
  sends(file('ticket.pkpass', 'application/vnd.apple.pkpass', wallet));
  sends(file('ticket.docx', 'application/octet-stream', letter));
  await x.looked();
  const rows = async () =>
    (await x.rowsOf())
      .map(({ data: d }) => [d['reference'] as string, d['start'], d['end'], d['status']] as const)
      .sort(([a], [b]) => a.localeCompare(b));
  const want = (status = 'booked') =>
    [first, third, second].map((f) => [f.reference, f.from, f.to, f === first ? status : 'booked']);
  assert.deepEqual(await rows(), want(), x.d.lines.slice(-8).join(''));
  assert.ok(x.asked.every((a) => !a.includes('passes.example')));
  assert.deepEqual(x.digests(), []);

  // The same calendar file made anew is the same mail, and one that says it is off takes the flight away.
  const asked = x.asked.length;
  sends(ics(['DTSTAMP:20270101T000000Z']));
  await x.looked();
  assert.equal(x.asked.length, asked);
  first.part.cancelled = true;
  sends(ics(['STATUS:CANCELLED']));
  await x.looked();
  assert.deepEqual(await rows(), want('cancelled'));

  sends(file('ticket.pkpass', 'application/vnd.apple.pkpass', Buffer.from('PK and no more')));
  await x.looked();
  assert.deepEqual(
    x.digests().map((c) => [c.title, c.items.map((i) => i.summary)]),
    [['Not in your trips', ['Look at it yourself: its file “ticket.pkpass” could not be read.']]],
  );
});
