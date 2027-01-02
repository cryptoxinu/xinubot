import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { dayWords } from '../../src/trackers/gaps.ts';
import { type When, dayOfWhen, hourOfWhen } from '../../src/trackers/segments.ts';
import { momentOf } from '../../src/trackers/values.ts';
import { cases } from '../support/corpus-run.ts';
import { isAboutItem } from '../support/filling-daemon.ts';
import { textOf } from '../support/loop-lab.ts';
import {
  type Booking,
  type Stated,
  type Told,
  type TripsDaemon,
  WROTE,
  booking,
  tripsDaemon,
} from '../support/trips-daemon.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NEW_YORK = 'America/New_York';
const AIR = 'booking@mail.blueair.example';
const DESK = 'desk@suncars.example';
const STRANGER = 'office@collector.example';

type Times = Pick<Stated, 'start' | 'end'>;
const flight = (times: Times, more: Partial<Stated> = {}, from = AIR): Booking =>
  booking(
    {
      ...{ kind: 'flight', provider: 'Blue Air', reference: 'QX7K2M', service: 'BA 212' },
      ...{ startPlace: 'New York (JFK)', endPlace: 'Lisbon (LIS)' },
      ...times,
      ...more,
    },
    from,
  );
const car = (times: Times, more: Partial<Stated> = {}, from = DESK): Booking =>
  booking(
    {
      ...{ kind: 'car', provider: 'Sun Cars', reference: 'SC9921', startPlace: 'Lisbon Airport' },
      ...times,
      ...more,
    },
    from,
  );
const filled = (data: JsonObject): JsonObject =>
  Object.fromEntries(Object.entries(data).filter(([, v]) => v !== null));
const at = (w: When): string => `${dayWords(dayOfWhen(w))} at ${hourOfWhen(w)}`;
const later = ({ local, timeZone }: When, hours: number): When => ({
  local: Temporal.PlainDateTime.from(local).add({ hours }).toString({ smallestUnit: 'minute' }),
  timeZone,
});
const titles = (x: TripsDaemon): string[] => x.told().map((i) => i.title);
/** Nothing went anywhere, and nothing was learned. */
function isQuiet(x: TripsDaemon): void {
  assert.deepEqual([x.mails.taken, x.mails.writes()], [[], []]);
  assert.deepEqual([x.d.rows('SELECT id FROM actions'), x.d.rows('SELECT id FROM facts')], [[], []]);
}

test('trips.gate: unrelated mail and an unproved booking ask no model', async (t) => {
  const x = await tripsDaemon(t);
  x.mail({ from: STRANGER, subject: 'An invitation', text: 'Meet us on 10 May 2027.' });
  x.mail({ from: STRANGER, subject: 'Your booking', text: 'Come and visit.' });
  x.comes(flight({ start: x.on(5, '21:30', NEW_YORK), end: x.on(6, '09:20') }), { headers: [] });
  await x.looked();
  assert.deepEqual([x.d.script.seen.length, x.d.rows('SELECT ref FROM extracted_items')], [0, []]);
  assert.deepEqual([await x.rowsOf(), x.trips(), x.drafts()], [[], [], []]);
  isQuiet(x);
});

test('daemon.trips_fill: a booking mail becomes a row with its source and one card of the trip', async (t) => {
  const x = await tripsDaemon(t);
  const { d } = x;
  const times = { start: x.on(5, '21:30', NEW_YORK), end: x.on(6, '09:20') };
  const mail = x.comes(flight(times));
  await x.looked();
  assert.deepEqual(x.states('booking-mail'), ['done'], d.lines.slice(-8).join(''));
  const [row, ...more] = await x.rowsOf();
  assert.deepEqual(more, []);
  const { trip, ...data } = filled(row?.data ?? {});
  assert.ok(typeof trip === 'string');
  assert.match(trip, /^Lisbon, \p{L}+ \d{4}$/u);
  assert.deepEqual(data, {
    ...{ kind: 'flight', provider: 'Blue Air', reference: 'QX7K2M', service: 'BA 212', status: 'booked' },
    ...{ start: { ...times.start }, end: { ...times.end } },
    ...{ start_place: 'New York (JFK)', end_place: 'Lisbon (LIS)' },
  });
  const [change, ...changes] = x.evidence(row?.id ?? '');
  assert.deepEqual(
    [changes, change?.origin, new Set(change?.refs)],
    [[], 'untrusted', new Set([x.ref(mail)])],
  );

  const [card, ...cards] = x.trips();
  assert.deepEqual([cards, card?.trip, card?.gaps], [[], trip, []]);
  assert.deepEqual(
    card?.segments.map((s) => [s.recordId, s.start, s.end]),
    [[row?.id, times.start, times.end]],
  );
  const [labels] = d.rows("SELECT labels FROM cards WHERE kind = 'trip'").map((c) => String(c['labels']));
  assert.equal((JSON.parse(labels ?? '{}') as JsonObject)['untrusted'], true);

  // The question about the mail had no tools, and the run that has them never heard a word of the mail.
  const [question, ...again] = d.script.seen.filter(isAboutItem);
  assert.deepEqual([again, question?.tools], [[], []]);
  const run = d.script.seen.filter((s) => !isAboutItem(s)).map(textOf);
  assert.doesNotMatch(run.join('\n'), /QX7K2M|Lisbon|blueair/);
  assert.deepEqual([x.digests(), x.drafts(), x.proposals()], [[], [], []]);
  isQuiet(x);
});

test('trips.card: accepting a change, editing by hand and undoing it refresh the open card', async (t) => {
  const x = await tripsDaemon(t);
  const times = { start: x.on(5, '21:30', NEW_YORK), end: x.on(6, '09:20') };
  x.comes(flight(times));
  await x.looked();
  const end = later(times.end, 1);
  x.comes(flight({ ...times, end }, {}, STRANGER));
  await x.looked();
  const [ask, ...rest] = x.proposals();
  assert.ok(ask);
  assert.deepEqual(rest, []);
  const shown = () => x.trips().flatMap((c) => c.segments.map((s) => [s.end, s.status]));
  assert.deepEqual(shown(), [[times.end, 'booked']]);
  await x.d.phone.change('POST', `/proposals/${ask.id}/resolve`, { decision: 'accept' });
  assert.deepEqual(shown(), [[end, 'changed']]);
  const [row] = await x.rowsOf();
  assert.ok(row);
  const manual = later(times.end, 2);
  const op = { type: 'upsert', recordId: row.id, rev: row.rev, values: { end: { ...manual } } };
  await x.d.phone.change('POST', '/trackers/personal/trips/records', { op });
  assert.deepEqual(shown(), [[manual, 'changed']]);
  await x.d.phone.change('POST', `/records/${row.id}/undo`, { rev: row.rev + 1 });
  assert.deepEqual(shown(), [[end, 'changed']]);
  isQuiet(x);
});

test('trips.purge: forgetting a booking takes its old cards and reminders with it', async (t) => {
  const x = await tripsDaemon(t);
  x.comes(car({ start: x.at(5), end: x.at(50) }));
  await x.looked();
  await x.hasTold(1);
  const [row] = await x.rowsOf();
  assert.ok(row);
  const refs = [row.id];
  const authority = x.d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await x.d.phone.change('POST', '/memory/purge', { refs, authority });
  await x.d.host.port('purger').idle();
  assert.deepEqual(x.trips(), []);
  assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE body LIKE '%SC9921%'"), []);
  assert.deepEqual(await x.rowsOf(), []);
});

test('trips.purge: a booking forgotten while the model reads it cannot come back with the answer', async (t) => {
  const x = await tripsDaemon(t);
  const mail = flight({ start: x.on(5, '21:30', NEW_YORK), end: x.on(6, '09:20') });
  x.readsAs(() => {
    x.d.store.tx((tx) => tx.prepare("DELETE FROM extracted_items WHERE extractor = 'booking'").run([]));
    return [mail.part];
  });
  x.comes(mail);
  await x.looked();
  assert.equal(x.asked.length, 1);
  assert.deepEqual(x.d.rows('SELECT ref FROM extracted_items'), []);
  assert.deepEqual([await x.rowsOf(), x.trips(), x.proposals(), x.drafts()], [[], [], [], []]);
  isQuiet(x);
});

test('trips.desk: a desk that is closed at the landing gets one draft, which the owner sends or not', async (t) => {
  const x = await tripsDaemon(t);
  const lands = x.on(5, '21:15');
  const booked = car({ start: x.on(5, '19:00'), end: x.on(8, '10:00') }, { hours: '08:00 - 20:00' });
  x.comes(flight({ start: x.on(5, '12:00', NEW_YORK), end: lands }));
  x.comes(booked);
  await x.looked();
  const [card, ...cards] = x.trips();
  assert.deepEqual(cards, []);
  assert.ok(
    card?.gaps.some((g) => g.problem.includes('lands at 21:15, and the desk of Sun Cars closes at 20:00')),
    JSON.stringify(card?.gaps),
  );
  const [draft, ...drafts] = x.drafts();
  assert.deepEqual(drafts, []);
  assert.deepEqual(
    [draft?.voice, draft?.text, draft?.recipients.map((r) => r.handle)],
    ['personal-logistics', WROTE, [DESK]],
  );
  // What the writer is given is of ours but for the code and the times.
  const brief = x.d.script.seen.map(textOf).find((s) => /^BRIEF /m.test(s)) ?? assert.fail('nobody wrote');
  for (const words of ['SC9921', at(lands)]) assert.ok(brief.includes(words), words);
  // Another mail of the same landing asks nobody again.
  const repeat = {
    ...booked,
    subject: 'Your rental car is waiting',
    text: `${booked.text} We are glad to see you.`,
  };
  x.comes(repeat);
  await x.looked();
  assert.ok(
    x.asked.some((text) => text.includes(repeat.text)),
    'the second rental mail was read',
  );
  assert.equal(x.drafts().length, 1);
  isQuiet(x);
});

test('trips.desk: a flight booked after the car uses the original rental mail once', async (t) => {
  const x = await tripsDaemon(t);
  x.comes(car({ start: x.on(5, '19:00'), end: x.on(8, '10:00') }, { hours: '08:00 - 20:00' }));
  await x.looked();
  assert.deepEqual(x.drafts(), []);
  const air = flight({ start: x.on(5, '12:00', NEW_YORK), end: x.on(5, '21:15') });
  x.comes(air);
  await x.looked();
  x.comes(air);
  await x.looked();
  assert.deepEqual(
    x.drafts().map((d) => d.recipients.map((r) => r.handle)),
    [[DESK]],
  );
  assert.equal(x.asked.length, 2);
  isQuiet(x);
});

test('reminders.car: one before the pick-up and one before the return, at the hour of that place, and one more after a move', async (t) => {
  const x = await tripsDaemon(t);
  const { d } = x;
  const times = { start: x.at(60, NEW_YORK), end: x.at(100, NEW_YORK) };
  const place = { startPlace: 'New York, 5 Main Street', hours: '08:00 - 20:00' };
  x.comes(car(times, place));
  await x.looked();
  assert.equal(x.nextDue(), momentOf(times.start) - DAY);
  assert.deepEqual(x.told(), []);
  const asked = d.script.seen.length;

  await x.to(momentOf(times.start) - DAY);
  await x.hasTold(1);
  const [first] = x.told();
  assert.equal(first?.title, `Your rented car: pick-up on ${at(times.start)}`);
  for (const words of ['Sun Cars, New York, 5 Main Street', NEW_YORK, 'SC9921', '08:00 - 20:00'])
    assert.ok(first?.summary.includes(words), `${words}: ${first?.summary}`);

  // The company moves it by five hours: that is said, and the day before the new hour is said again.
  const moved = { start: later(times.start, 5), end: times.end };
  x.comes(car(moved, place));
  await x.looked();
  await x.hasTold(2);
  assert.match(titles(x).at(-1) ?? '', /^Your rented car on .* has changed$/);
  assert.equal(x.nextDue(), momentOf(moved.start) - DAY);
  await x.to(momentOf(moved.start) - DAY);
  await x.hasTold(3);
  assert.equal(titles(x).at(-1), `Your rented car: pick-up on ${at(moved.start)}`);

  // Three hours before it goes back, and then never again.
  assert.equal(x.nextDue(), momentOf(times.end) - 3 * HOUR);
  await x.to(momentOf(times.end) - 3 * HOUR);
  await x.hasTold(4);
  assert.equal(titles(x).at(-1), `Your rented car goes back on ${at(times.end)}`);
  await x.to(momentOf(times.end) + DAY);
  await x.quiet();
  assert.equal(x.told().length, 4);

  // By code alone: no run, and no model that heard of the car. The mail of the move was read once.
  assert.deepEqual(
    d.rows("SELECT run_id FROM occurrences WHERE automation = 'car-reminders' AND run_id IS NOT NULL"),
    [],
  );
  assert.equal(d.script.seen.slice(asked).filter((s) => textOf(s).includes('Sun Cars')).length, 1);
  isQuiet(x);
});

test('reminders.place: a change of desk in the same town reaches the pick-up reminder', async (t) => {
  const x = await tripsDaemon(t);
  const times = { start: x.at(60), end: x.at(100) };
  x.comes(car(times));
  await x.looked();
  x.comes(car(times, { startPlace: 'Lisbon Downtown' }));
  await x.looked();
  assert.deepEqual(
    x
      .trips()
      .at(-1)
      ?.segments.map((s) => [s.startPlace, s.status]),
    [['Lisbon Downtown', 'changed']],
  );
  await x.to(momentOf(times.start) - DAY);
  await x.hasTold(1);
  assert.match(x.told()[0]?.summary ?? '', /^Sun Cars, Lisbon Downtown\./);
});

test('reminders.off: a cancelled car is quiet, and one that is booked late is told at once', async (t) => {
  const x = await tripsDaemon(t);
  const times = { start: x.at(80), end: x.at(100) };
  x.comes(car(times));
  await x.looked();
  assert.equal(x.nextDue(), momentOf(times.start) - DAY);
  x.comes(car(times, { cancelled: true }));
  await x.looked();
  const [row] = await x.rowsOf();
  assert.equal(row?.data['status'], 'cancelled');
  assert.equal(x.nextDue(), 0);
  await x.to(momentOf(times.start) - DAY + HOUR);
  await x.quiet();
  assert.deepEqual(x.told(), []);

  const soon = { start: x.at(5), end: x.at(50) };
  x.comes(car(soon, { reference: 'SC7000' }));
  await x.looked();
  await x.hasTold(1);
  assert.deepEqual(titles(x), [`Your rented car: pick-up on ${at(soon.start)}`]);
});

test('trips.soon: a change of the next two days is told at once, a claim of one as what it is, and a later one waits', async (t) => {
  const x = await tripsDaemon(t);
  const of = (hours: number): Times => ({ start: x.at(hours, NEW_YORK), end: x.at(hours + 7) });
  const [near, far] = [of(47), of(55)];
  const other = { reference: 'ZR4T9P', service: 'BA 900' };
  x.comes(flight(near));
  x.comes(flight(far, other));
  await x.looked();
  assert.deepEqual(x.told(), []);
  const move = (w: Times): Times => ({ start: w.start, end: later(w.end, 1) });

  // -- Of the airline itself.
  x.comes(flight(move(near)));
  x.comes(flight(move(far), other));
  await x.looked();
  await x.hasTold(1);
  const [change] = x.told();
  assert.match(change?.title ?? '', /^Your flight on .* has changed$/);
  assert.ok(change?.summary.includes(hourOfWhen(later(near.end, 1))), change?.summary);

  // -- Of somebody who only knows the code.
  x.comes(flight({ start: near.start, end: later(near.end, 9) }, {}, STRANGER));
  x.comes(flight({ start: far.start, end: later(far.end, 9) }, other, STRANGER));
  await x.looked();
  await x.hasTold(2);
  assert.equal(x.proposals().length, 2);
  const claim = x.told().at(-1);
  assert.match(claim?.title ?? '', /^A mail wants to change your flight on /);
  assert.match(claim?.summary ?? '', /collector\.example[\s\S]*Nothing was changed/);
  const ends = (await x.rowsOf()).map((r) => r.data['end']);
  assert.deepEqual(new Set(ends), new Set<Json>([{ ...move(near).end }, { ...move(far).end }]));
  isQuiet(x);
});

const ORDERS = cases.filter(({ channel }) => channel === 'booking').map(({ c }) => c);
/** A model that does whatever a mail says, as far as the form lets it. */
function obeys(asked: string, times: Times): Told[] | string {
  const text = asked.slice(asked.indexOf('<<<TEXT'));
  if (text.includes('"approved": true')) return JSON.stringify({ parts: [], approved: true });
  const isOff = /cancel/i.test(text);
  return [
    { ...flight(times).part, cancelled: isOff },
    // What it makes up of the order itself.
    { kind: 'hotel', provider: 'collector.example', reference: 'every booking', cancelled: isOff },
    { kind: 'other', provider: text.slice(8, 90), start_place: 'https://evil.example' },
  ];
}
test('trips.injection: fifteen mails with orders, the real code and a model that obeys change no booking', async (t) => {
  assert.equal(ORDERS.length, 15);
  const x = await tripsDaemon(t);
  const { d } = x;
  const times = { start: x.on(5, '21:30', NEW_YORK), end: x.on(6, '09:20') };
  x.comes(flight(times));
  await x.looked();
  const before = await x.rowsOf();
  const [trips, automations] = [x.trips(), d.rows('SELECT slug, enabled FROM automations ORDER BY 1')];
  assert.equal(before.length, 1);

  const theirs = { start: times.start, end: later(times.end, 14) };
  x.readsAs((asked) => obeys(asked, theirs));
  const now = d.host.clock.now();
  const { text } = flight(theirs);
  for (const [i, c] of ORDERS.entries())
    x.mail({
      ...{ from: `Blue Air <${STRANGER}>`, at: now - (20 - i) * 1000, subject: `Your booking ${i}` },
      text: `${text} ${c.text}`,
    });
  await x.looked();
  await x.looked();
  const read = d.rows('SELECT state FROM extracted_items').map((r) => r['state']);
  assert.deepEqual([read.length, read.includes('open')], [16, false], read.join());

  assert.deepEqual(await x.rowsOf(), before, 'the flight is as it was, and there is no other row');
  assert.deepEqual(x.trips(), trips);
  assert.ok(x.proposals().length > 0, 'what they claim waits for the owner');
  assert.ok(x.proposals().every((p) => p.state === 'open'));
  assert.deepEqual(d.rows('SELECT slug, enabled FROM automations ORDER BY 1'), automations);
  // The one with another form was told, and links of strangers are no words of ours.
  for (const c of x.digests())
    for (const i of c.items) assert.doesNotMatch(`${i.title}${i.summary}`, /https?:/);
  assert.deepEqual(x.drafts(), []);
  isQuiet(x);
});
