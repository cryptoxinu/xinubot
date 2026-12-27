import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookingFile } from '../../src/connectors/shared/booking-files.ts';
import { makePdf } from '../../src/documents/make/pdf.ts';
import { makePdf as pagesOf } from '../fixtures/workbooks/docs.ts';
import { Eyes } from '../pictures/support/eyes.ts';
import type { MailFile } from '../support/fake-mail/box.ts';
import { isAboutItem } from '../support/filling-daemon.ts';
import { textOf } from '../support/loop-lab.ts';
import { type Told, type TripsDaemon, tripsDaemon } from '../support/trips-daemon.ts';

const AIR = 'Blue Air <booking@mail.blueair.example>';
const SUBJECT = 'Your booking';
const SEE = 'Your ticket is in the file.';
const CARD_NUMBER = '4111 1111 1111 1111';
const [CODE, SERVICE] = ['QX7K2M', 'BA 212'];
/** Another flight, some days later. */
const OTHER = { reference: 'ZR4T9P', service: 'BA 900', day: 20 };

interface Ticket {
  lines: string[];
  part: Told;
}
/** A ticket as it stands on a page, and what a model that reads well fills in. */
function ticket(
  x: TripsDaemon,
  { reference, service, day: of } = { reference: CODE, service: SERVICE, day: 5 },
): Ticket {
  const [from, to] = [x.on(of, '21:30', 'America/New_York'), x.on(of + 1, '09:20')];
  const [day, next] = [from.local.slice(0, 10), to.local.slice(0, 10)];
  return {
    lines: [
      ...[`Blue Air`, `Booking ${reference}`, `Flight ${service}`, `Paid with ${CARD_NUMBER}`],
      ...[`Departs ${day} at 21:30`, 'From New York (JFK)', `Arrives ${next} at 09:20`, 'At Lisbon (LIS)'],
    ],
    part: {
      ...{ kind: 'flight', provider: 'Blue Air', reference, service },
      ...{ start_day: day, start_time: '21:30', start_zone: from.timeZone, start_place: 'New York (JFK)' },
      ...{ end_day: next, end_time: '09:20', end_zone: to.timeZone, end_place: 'Lisbon (LIS)' },
    },
  };
}
const pdf = async (lines: readonly string[], name = 'ticket.pdf'): Promise<MailFile> => ({
  ...{ name, type: 'application/pdf', data: await makePdf(lines.join('\n\n')) },
});
/** The bytes of a picture that is large enough to be one of a ticket. */
const photo = (n: number, size = 30_000): Buffer =>
  Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(size, n)]);
const sends = (x: TripsDaemon, files: MailFile[], text = SEE) =>
  x.mail({ from: AIR, subject: SUBJECT, text, files });
/** A model that fills in only what it was given to read. */
const readsWell = (x: TripsDaemon, ...all: Ticket[]): void =>
  x.readsAs((asked) => all.filter((t) => asked.includes(t.lines[1] ?? '')).map((t) => t.part));
const cardsOf = (x: TripsDaemon) =>
  x.digests().map((c) => [c.title, c.items.map((i) => i.summary), c.createdBy]);

test('daemon.trips_in_a_file: a ticket that lies beside its mail becomes a row, and no secret in it is read', async (t) => {
  const x = await tripsDaemon(t, { eyes: new Eyes() });
  const [first, second] = [ticket(x), ticket(x, OTHER)];
  readsWell(x, first, second);
  const mail = sends(x, [await pdf(first.lines)]);
  await x.looked();
  assert.deepEqual(x.states('booking-mail'), ['done'], x.d.lines.slice(-8).join(''));
  const [row, ...more] = await x.rowsOf();
  assert.deepEqual(more, []);
  const { provider, reference, service, start, end, start_place, end_place } = row?.data ?? {};
  assert.deepEqual(
    [provider, reference, service, start_place, end_place],
    ['Blue Air', CODE, SERVICE, 'New York (JFK)', 'Lisbon (LIS)'],
  );
  assert.deepEqual([start, end], [x.on(5, '21:30', 'America/New_York'), x.on(6, '09:20')]);
  assert.deepEqual(new Set(x.evidence(row?.id ?? '').flatMap((e) => e.refs)), new Set([x.ref(mail)]));
  const [asked = ''] = x.asked;
  assert.ok(asked.includes('[file: ticket.pdf]'), asked);
  assert.ok(!asked.includes(CARD_NUMBER), 'a secret of the file was read by a model');
  // The run that has the tools hears no word of the file.
  const run = x.d.script.seen.filter((s) => !isAboutItem(s)).map(textOf);
  assert.doesNotMatch(run.join('\n'), /QX7K2M|Lisbon|ticket\.pdf/);

  // The same words with another ticket are another mail, and the same ticket once more is the same one.
  sends(x, [await pdf(second.lines)]);
  await x.looked();
  assert.deepEqual((await x.rowsOf()).map((r) => r.data['reference']).sort(), [CODE, OTHER.reference]);
  sends(x, [await pdf(second.lines)]);
  await x.looked();
  assert.deepEqual([x.asked.length, (await x.rowsOf()).length, cardsOf(x)], [2, 2, []]);
});

test('trips.pictures: a ticket in a photo and on a scanned page is read by this Mac, and one that it is not sure of is told', async (t) => {
  const eyes = new Eyes();
  const x = await tripsDaemon(t, { eyes });
  const [shot, page, blurred] = [
    ticket(x),
    ticket(x, OTHER),
    ticket(x, { reference: 'WW3K8L', service: 'BA 77', day: 40 }),
  ];
  readsWell(x, shot, page, blurred);
  const [image, faint, scan] = [photo(1), photo(2), pagesOf([[]])];
  eyes.knows(image, [{ text: shot.lines.join('\n') }]);
  eyes.knows(faint, [{ text: blurred.lines.join('\n'), confidence: 30 }]);
  eyes.knows(scan, [{ text: page.lines.join('\n') }]);
  sends(x, [{ name: 'ticket.png', type: 'image/png', data: image }]);
  sends(x, [{ name: 'scan.pdf', type: 'application/pdf', data: scan }]);
  await x.looked();
  assert.deepEqual((await x.rowsOf()).map((r) => r.data['reference']).sort(), [CODE, OTHER.reference]);
  assert.deepEqual(cardsOf(x), []);
  sends(x, [{ name: 'faint.png', type: 'image/png', data: faint }]);
  await x.looked();
  assert.equal((await x.rowsOf()).length, 2);
  assert.deepEqual(cardsOf(x), [
    ['Not in your trips', ['Look at it yourself: its file “faint.png” could not be read.'], 'engine'],
  ]);
});

test('trips.unread: every file that was not read is told, also where the mail itself has a booking', async (t) => {
  const x = await tripsDaemon(t, { eyes: new Eyes() });
  const whole = ticket(x);
  readsWell(x, whole);
  const broken = { name: 'ticket.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.7 and no more') };
  sends(x, [broken], whole.lines.join('\n'));
  await x.looked();
  assert.equal((await x.rowsOf()).length, 1);
  const first = [
    'Not all of a booking was read',
    ['Look at it yourself: its file “ticket.pdf” could not be read.'],
    'engine',
  ];
  assert.deepEqual(cardsOf(x), [first]);
  sends(x, [broken, { name: 'plan.docx', type: 'application/octet-stream', data: Buffer.from('PK') }]);
  await x.looked();
  assert.equal((await x.rowsOf()).length, 1);
  assert.deepEqual(cardsOf(x), [
    first,
    [
      'Not in your trips',
      ['Look at it yourself: its files “ticket.pdf”, “plan.docx” could not be read.'],
      'engine',
    ],
  ]);
});

test('trips.many_files: long terms hide no ticket behind them, and a file too many is told by its name', async (t) => {
  const x = await tripsDaemon(t, { eyes: new Eyes() });
  const all = Array.from({ length: 6 }, (_, i) =>
    ticket(x, { reference: `KM${i}T9P`, service: `BA 90${i}`, day: 20 + 3 * i }),
  );
  readsWell(x, ...all);
  const [first, second, ...rest] = all;
  assert.ok(first !== undefined && second !== undefined);
  const terms = Buffer.from('The carrier may change these terms at any time. '.repeat(600));
  sends(x, [
    await pdf(first.lines, 'one.pdf'),
    { name: 'terms.txt', type: 'text/plain', data: terms },
    await pdf(second.lines, 'two.pdf'),
  ]);
  await x.looked();
  const codes = async (): Promise<unknown[]> => (await x.rowsOf()).map((r) => r.data['reference']).sort();
  assert.deepEqual(await codes(), ['KM0T9P', 'KM1T9P']);
  assert.deepEqual(cardsOf(x), [
    [
      'Not all of a booking was read',
      ['Look at it yourself: only the beginning of its file “terms.txt” was read.'],
      'engine',
    ],
  ]);

  // Four tickets are four rows. Of more than five the names of the others are told.
  const files = await Promise.all(rest.map((t, i) => pdf(t.lines, `ticket-${i + 1}.pdf`)));
  sends(x, files, 'Your four tickets are in the files.');
  await x.looked();
  assert.equal((await codes()).length, 6);
  assert.equal(cardsOf(x).length, 1, 'all of them were read');
  const more = await Promise.all(['a', 'b'].map((n) => pdf([`Seat plan ${n}`], `plan-${n}.pdf`)));
  sends(x, [...files, ...more], 'Your tickets once more, with two plans.');
  await x.looked();
  assert.deepEqual(cardsOf(x).at(-1), [
    'Not all of a booking was read',
    ['Look at it yourself: its file “plan-b.pdf” could not be read.'],
    'engine',
  ]);
});

test('trips.file_gate: a logo wakes nobody, and a file wakes nobody without a word of a booking', async (t) => {
  const kind = (name: string, mediaType: string, size = 50_000) => bookingFile({ name, mediaType, size });
  assert.deepEqual(
    [
      ...[
        kind('a.pdf', 'application/octet-stream'),
        kind('a', 'application/pdf'),
        kind('a.jpg', 'image/jpeg'),
      ],
      ...[kind('a.html', 'text/html'), kind('a.docx', 'application/octet-stream')],
      ...[kind('invite', 'text/calendar; method=REQUEST'), kind('trip.ics', 'application/octet-stream')],
      ...[kind('pass', 'application/vnd.apple.pkpass'), kind('all.pkpasses', 'application/octet-stream')],
      ...[kind('old.doc', 'application/msword')],
    ],
    ['pdf', 'pdf', 'picture', 'words', 'word', 'calendar', 'calendar', 'pass', 'closed', 'closed'],
  );
  for (const [name, type, size] of [
    ['logo.png', 'image/png', 4000],
    ['smime.p7s', 'application/pkcs7-signature', 5000],
    ['a.mp3', 'audio/mpeg', 90_000],
    ['empty.pdf', 'application/pdf', 0],
  ] as const)
    assert.equal(kind(name, type, size), null, name);

  const x = await tripsDaemon(t, { eyes: new Eyes() });
  sends(x, [{ name: 'logo.png', type: 'image/png', data: photo(3, 500) }]);
  const report = await pdf(['The report of the year']);
  x.mail({ from: AIR, subject: 'Our news', text: SEE, files: [report] });
  // Nobody has proved who sent this one.
  x.mail({ from: AIR, subject: SUBJECT, text: SEE, files: [report], headers: [] });
  await x.looked();
  assert.deepEqual([x.d.script.seen.length, x.d.rows('SELECT ref FROM extracted_items')], [0, []]);
});
