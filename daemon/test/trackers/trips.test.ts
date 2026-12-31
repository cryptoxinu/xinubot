import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { FROM_OUTSIDE, shippedTracker } from './support/lab.ts';
import { deadlinesOf } from '../../src/trackers/deadlines.ts';
import { reminderSource } from '../../src/trackers/reminders.ts';
import { writeSchema } from '../../src/trackers/schema.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { tripOf } from '../../src/trackers/trip-card.ts';
import type { Booked } from '../../src/trackers/extractors/booking.ts';
import {
  type TripsLab,
  ACCOUNT,
  AIR,
  CARS,
  HOTEL,
  car,
  flight,
  hotel,
  part,
  tripsLab,
  when,
} from './support/trips-lab.ts';

const HOUR = 60 * 60_000;
const OTHER = 'mail.elsewhere.example';
const card = (x: TripsLab, name: string) =>
  x.store.readTx((r) => tripOf(r, 'personal', name)) ?? assert.fail(`no trip ${name}`);

test('trips.assemble: a flight, a stay and a car are one trip, in whatever order their mails come', async (t) => {
  const three: [Booked, string][] = [
    [flight(), AIR],
    [hotel(), HOTEL],
    [car(), CARS],
  ];
  const orders = three.flatMap((a) =>
    three.filter((b) => b !== a).map((b) => [a, b, ...three.filter((c) => c !== a && c !== b)]),
  );
  assert.equal(orders.length, 6);
  for (const order of orders) {
    const x = await tripsLab(t);
    for (const [p, domain] of order) x.mail([p], domain);
    const said = order.map(([p]) => p.kind).join();
    assert.deepEqual(
      x.segments().map((s) => s.trip),
      ['Lisbon, May 2027', 'Lisbon, May 2027', 'Lisbon, May 2027'],
      said,
    );
    const { card: shown } = card(x, 'Lisbon, May 2027');
    assert.deepEqual(
      shown.segments.map((s) => [s.kind, s.start, s.end]),
      [
        ['flight', flight().start, flight().end],
        ['car', car().start, car().end],
        [
          'hotel',
          { local: '2027-05-07', timeZone: 'Europe/Lisbon' },
          { local: '2027-05-10', timeZone: 'Europe/Lisbon' },
        ],
      ],
      said,
    );
    assert.deepEqual(
      shown.gaps.map((g) => g.problem),
      ['No place to sleep in the night from 10 May to 11 May.'],
      said,
    );
    assert.deepEqual(x.questions(), []);
  }
});

test('trips.changes: a change with the code from the right place is written at once, and nothing else is', async (t) => {
  const x = await tripsLab(t);
  x.mail([flight()], AIR);
  const { id } = x.segment('flight');
  const [was] = x.revisions(id);
  const later = when('2027-05-07T11:55');

  await t.test('from another place it is one question, with a line for each field', async () => {
    const before = x.row(id);
    const out = x.mail([flight({ start: when('2027-05-06T23:59', 'America/New_York'), end: later })], OTHER);
    assert.deepEqual([out.records.map((r) => r.change), out.trips], [['unchanged'], []]);
    assert.deepEqual(x.row(id), before);
    const [ask, ...more] = x.proposals();
    assert.deepEqual([out.proposals, more], [[ask?.id], []]);
    assert.match(ask?.diff ?? '', /23:59[\s\S]*11:55/);
    await x.reject(ask?.id ?? '');
    // The same from there does not ask again.
    x.mail([flight({ start: when('2027-05-06T23:59', 'America/New_York'), end: later })], OTHER);
    assert.deepEqual(x.proposals(), []);
  });
  await t.test(
    'from a name below the one that wrote first it is written, and the old time stays in the history',
    () => {
      const out = x.mail([flight({ end: later })], 'news.blueair.example');
      assert.deepEqual([out.records.map((r) => r.change), out.proposals], [['changed'], []]);
      const now = x.segment('flight');
      assert.deepEqual([now.end, now.status], [later, 'changed']);
      const last = x.revisions(id).at(-1);
      assert.deepEqual([last?.before?.['end'], last?.origin], [{ ...flight().end }, 'untrusted']);
      assert.equal(last?.evidence[0]?.senderDomain, 'news.blueair.example');
      assert.equal(was?.evidence[0]?.senderDomain, AIR);
    },
  );
  await t.test('an older mail that comes late, and the same once more, change nothing', () => {
    for (const [p, o] of [
      [flight({ end: when('2027-05-07T08:00') }), { ago: 40 * 24 * HOUR }],
      [flight({ end: later }), {}],
    ] as const)
      assert.deepEqual(
        x.mail([p], AIR, o).records.map((r) => r.change),
        ['unchanged'],
      );
    assert.deepEqual(x.segment('flight').end, later);
  });
  await t.test('a new number is found by its route', () => {
    x.mail([flight({ service: 'BA 214', end: later })], AIR);
    assert.deepEqual([x.segments().length, x.segment('flight').service], [1, 'BA 214']);
  });
  await t.test('one without a code only asks, and from elsewhere it is not even that', () => {
    const plain = flight({ reference: null, service: 'BA 214', end: when('2027-05-07T15:00') });
    const theirs = x.mail([plain], AIR);
    assert.deepEqual([theirs.proposals.length, theirs.leftOut], [1, []]);
    const other = x.mail([plain], OTHER);
    assert.deepEqual([other.proposals, other.leftOut], [[], ['Blue Air BA 214']]);
    assert.deepEqual(x.segment('flight').end, later);
  });
  await t.test('it is cancelled by them alone, and what was cancelled comes back as a question', async () => {
    for (const p of x.proposals()) await x.reject(p.id);
    const off = flight({ service: 'BA 214', isCancelled: true });
    x.mail([off], OTHER);
    assert.equal(x.segment('flight').status, 'changed');
    x.mail([off], AIR);
    assert.equal(x.segment('flight').status, 'cancelled');
    x.mail([flight({ service: 'BA 214', end: when('2027-05-07T18:00') })], AIR);
    assert.equal(x.segment('flight').status, 'cancelled');
    assert.match(x.proposals().at(-1)?.diff ?? '', /18:00/);
  });
});

test('trips.places: details fill in a location, and a new terminal or return desk moves it', async (t) => {
  const x = await tripsLab(t);
  x.mail([car({ startPlace: 'Lisbon', endPlace: 'Porto Airport' })], CARS);
  const { id } = x.segment('car');
  x.mail([car()], CARS);
  const detailed = x.segment('car');
  assert.deepEqual([detailed.id, detailed.startPlace, detailed.status], [id, car().startPlace, 'booked']);
  for (const startPlace of ['Lisbon', 'Lisbon, Portugal', 'Lisbon Airport', 'LISBON AIRPORT TERMINAL 1']) {
    const out = x.mail([car({ startPlace })], CARS);
    assert.deepEqual(out.trips, []);
    assert.deepEqual(x.segment('car'), detailed);
  }

  const moved = car({ startPlace: 'Lisbon Airport, Terminal 2', endPlace: 'Porto Downtown' });
  assert.equal(x.mail([moved], OTHER).proposals.length, 1);
  assert.deepEqual(x.segment('car'), detailed);
  const out = x.mail([moved], CARS);
  assert.deepEqual(out.trips, [detailed.trip]);
  const now = x.segment('car');
  assert.deepEqual(
    [now.id, now.startPlace, now.endPlace, now.status],
    [id, moved.startPlace, moved.endPlace, 'changed'],
  );
  x.mail([car({ startPlace: 'Porto Airport' })], CARS);
  assert.equal(x.segment('car').startPlace, 'Porto Airport');
});

test('trips.languages: one town in two languages is one trip, and its name moves nothing', async (t) => {
  const x = await tripsLab(t);
  x.mail([flight()], AIR);
  const bed = hotel({ startPlace: 'Casa Verde, Rua Augusta 12, 1100-053 Lissabon' });
  const { trips, proposals } = x.mail([bed], HOTEL);
  assert.deepEqual([trips, proposals, x.questions()], [['Lisbon, May 2027'], [], []]);
  const before = x.segment('flight');
  const again = x.mail([flight({ startPlace: 'Nueva York (JFK)', endPlace: 'Lissabon (LIS)' })], AIR);
  assert.deepEqual([again.trips, x.segment('flight')], [[], before]);
});

test('trips.listed: a name on the list of the owner changes a booking as the one behind it does, and a mailbox for anybody never', async (t) => {
  const x = await tripsLab(t);
  const template = shippedTemplates().find((s) => s.slug === 'trips') ?? assert.fail();
  const text = writeSchema({ ...template, booking_domains: ['agency.example', 'gmail.com'] });
  x.put({ 'spaces/personal/trackers/trips.yaml': text });
  x.mail([car()], CARS);
  const moved = car({ start: when('2027-05-07T12:30') });
  x.mail([moved], 'gmail.com');
  assert.deepEqual([x.segment('car').start, x.proposals().length], [car().start, 1]);
  x.mail([moved], 'desk.agency.example');
  assert.deepEqual(x.segment('car').start, moved.start);
});

test('trips.owner: what the owner wrote themself is changed by no mail but one of their list', async (t) => {
  const x = await tripsLab(t);
  const { start, end } = car();
  const values = {
    ...{ trip: 'Lisbon', kind: 'car', provider: 'Sun Cars', reference: 'SC9921' },
    ...{ start: { ...start }, end: { ...end }, start_place: 'Lisbon' },
  };
  await x.edit({ type: 'upsert', values }, 'personal/trips');
  x.mail([car({ start: when('2027-05-07T15:00') })], CARS);
  assert.deepEqual([x.segment('car').start, x.proposals().length], [start, 1]);
});

test('trips.distinct: what fits two things is asked or left out, and never guessed', async (t) => {
  await t.test('two companies may use the same code and flight number', async () => {
    const x = await tripsLab(t);
    x.mail([flight()], AIR);
    x.mail([flight({ provider: 'Green Air' })], OTHER);
    x.mail([flight({ provider: 'Green Air', isCancelled: true })], OTHER);
    assert.deepEqual(
      x.segments().map((s) => [s.provider, s.status]),
      [
        ['Blue Air', 'booked'],
        ['Green Air', 'cancelled'],
      ],
    );
    assert.deepEqual(x.proposals(), []);
  });
  await t.test(
    'two flights of one booking are two rows, and a mail that means one of them says which',
    async () => {
      const x = await tripsLab(t);
      const back = flight({
        ...{ service: 'BA 213', startPlace: 'Lisbon (LIS)', endPlace: 'New York (JFK)' },
        ...{ start: when('2027-05-11T14:00'), end: when('2027-05-11T17:05', 'America/New_York') },
      });
      x.mail([flight(), back], AIR);
      assert.deepEqual(
        x.segments().map((s) => s.trip),
        ['Lisbon, May 2027', 'Lisbon, May 2027'],
      );
      const vague = part({ kind: 'flight', provider: 'Blue Air', reference: 'QX7K2M', isCancelled: true });
      const out = x.mail([vague], AIR);
      assert.deepEqual([out.leftOut, out.records], [['Blue Air'], []]);
      assert.deepEqual(
        x.segments().map((s) => s.status),
        ['booked', 'booked'],
      );
      x.mail([flight({ ...back, start: when('2027-05-11T15:30') })], AIR);
      assert.deepEqual(
        x.segments().map((s) => s.status),
        ['booked', 'changed'],
      );
    },
  );
  await t.test('a car between two trips is a trip of its own until the owner has said', async () => {
    const x = await tripsLab(t);
    const values = (trip: string, from: string, to: string) => ({
      ...{ trip, kind: 'hotel', provider: trip, reference: trip, start_place: 'Lisbon' },
      ...{ start: { ...when(from) }, end: { ...when(to) } },
    });
    await x.edit(
      { type: 'upsert', values: values('With Mia', '2027-05-05T15:00', '2027-05-07T10:00') },
      'personal/trips',
    );
    await x.edit(
      { type: 'upsert', values: values('The fair', '2027-05-11T15:00', '2027-05-13T10:00') },
      'personal/trips',
    );
    x.mail([car()], CARS);
    const [q, ...more] = x.questions();
    assert.deepEqual(more, []);
    assert.equal(q?.prompt, 'Which trip does Sun Cars on 7 May belong to?');
    assert.deepEqual(q?.options, ['With Mia', 'The fair', 'All of it is one trip', 'A trip of its own']);
    assert.equal(x.segment('car').trip, 'Lisbon, May 2027');
    x.answers('The fair');
    assert.equal(x.segment('car').trip, 'The fair');
    const revision = x.revisions(x.segment('car').id).at(-1);
    assert.equal(revision?.origin, 'owner');
    assert.ok(revision.labels.privateSources.includes(ACCOUNT));
  });
});

test('trips.cancelled: a booking that nobody knows and that is off is a row and no trip on a card', async (t) => {
  const x = await tripsLab(t);
  const out = x.mail([car({ isCancelled: true })], CARS);
  assert.deepEqual([x.segment('car').status, out.trips], ['cancelled', []]);
});

test('trips.plain_write: a bot that has read a stranger changes and removes no booking with the plain tool', async (t) => {
  const x = await tripsLab(t);
  x.mail([car()], CARS);
  const { id } = x.segment('car');
  const talk = x.chat({ space: 'personal', labels: FROM_OUTSIDE });
  await x.tell(talk, 'The mail says that it is off.');
  const about = { collection: 'trips', key: { provider: 'Sun Cars', reference: 'SC9921', service: null } };
  assert.match(
    await x.refused(talk, 'remove', { collection: 'trips', recordId: id, reason: 'It is off.' }),
    /^policy_blocked/,
  );
  await x.use(talk, 'upsert', { ...about, values: { status: 'cancelled' } });
  assert.equal(x.proposals().length, 1);
  assert.equal(x.segment('car').status, 'booked');
});

test('trips.deadlines: the morning card has what is of today, what mails have changed since, and what is overdue', async (t) => {
  const x = await tripsLab(t);
  x.put(shippedTracker('personal', 'pipeline'));
  x.mail([flight(), hotel(), car()], AIR);
  const step = (contact: string, due: string, stage = 'meeting') =>
    x.edit(
      {
        type: 'upsert',
        values: { firm: 'Birch', contact, next_step: `Call ${contact}`, next_step_due: due, stage },
      },
      'personal/pipeline',
    );
  await step('Orla', '2027-05-04');
  await step('Pat', '2027-05-07');
  await step('Later', '2027-05-09');
  await step('Over', '2027-05-01', 'passed');
  const since = x.clock.now();
  await x.wait(1000);
  x.mail([car({ end: when('2027-05-11T12:00') })], AIR);
  const at = Date.parse('2027-05-07T07:00:00Z');
  const lines = (from: number) =>
    x.store.readTx((r) => deadlinesOf(r, 'personal', at, from)).items.map((i) => [i.title, i.summary]);
  const today = [
    ['Blue Air BA 212 lands today', 'at 09:20, Lisbon (LIS) · code QX7K2M'],
    ['Sun Cars is picked up today', 'at 11:00, Lisbon Airport, Terminal 1 · code SC9921'],
    ['Casa Verde begins today', 'Casa Verde, Rua Augusta 12, 1100-053 Lisbon, Portugal · code CV-48213'],
  ];
  const steps = [
    ['Call Orla', 'Birch, Orla · overdue since 4 May'],
    ['Call Pat', 'Birch, Pat · due today'],
  ];
  const [moved, ...rest] = lines(since).slice(3);
  assert.deepEqual(lines(since).slice(0, 3), today);
  assert.equal(moved?.[0], 'Sun Cars has changed');
  assert.match(moved?.[1] ?? '', /^Ends: 2027-05-11 10:00.* → 2027-05-11 12:00/);
  assert.deepEqual(rest, steps);
  // It was told on the card before.
  await x.wait(1000);
  assert.deepEqual(lines(x.clock.now()), [...today, ...steps]);
  const { accounts } = x.store.readTx((r) => deadlinesOf(r, 'personal', at, since));
  assert.ok(
    accounts.some((a) => a.startsWith('acc_')),
    'it goes with the mail account',
  );
});

test('reminders.recheck: what was moved or cancelled between the look and the word is not said', async (t) => {
  const x = await tripsLab(t);
  const source = reminderSource({ clock: x.clock, store: () => x.store });
  const w = { bot: 'travel', space: 'personal' } as Parameters<typeof source.poll>[0];
  const { signal } = new AbortController();
  const look = async (state: Json | null = null) => {
    const { firings, state: next } = await source.poll(w, state, signal);
    return { keys: firings.map((f) => f.key), state: next };
  };
  const holds = (keys: string[]): readonly string[] =>
    x.store.readTx((r) => source.recheck?.(r, w, keys, 'delivery').keys ?? assert.fail());
  const at = (hours: number) => ({
    local: Temporal.Instant.fromEpochMilliseconds(x.clock.now() + hours * HOUR)
      .toZonedDateTimeISO('Europe/Lisbon')
      .toPlainDateTime()
      .toString({ smallestUnit: 'minute' }),
    timeZone: 'Europe/Lisbon',
  });
  x.mail([car({ start: at(23), end: at(90) })], CARS);
  const { id } = x.segment('car');
  const first = await look();
  assert.equal(first.keys.length, 1);
  assert.match(first.keys[0] ?? '', new RegExp(`^car:${id}:pickup:`));
  assert.deepEqual(holds(first.keys), first.keys);
  const template = shippedTemplates().find((x) => x.slug === 'trips') ?? assert.fail();
  x.put({ 'spaces/personal/trackers/trips.yaml': writeSchema({ ...template, private: true }) });
  const other = { ...w, bot: 'elsewhere' };
  assert.deepEqual((await source.poll(other, null, signal)).firings, []);
  assert.deepEqual(
    x.store.readTx((r) => source.recheck?.(r, other, first.keys, 'delivery').keys),
    [],
  );

  // Moved: the old hour is no news any more, the move itself is, and the new hour has its own.
  await x.wait(1000);
  x.mail([car({ start: at(30), end: at(90) })], CARS);
  assert.deepEqual(holds(first.keys), []);
  const second = await look(first.state);
  const { rev } = x.row(id);
  assert.deepEqual(second.keys, [`soon:${id}:${rev}`]);
  const next = Number((second.state as { next: number }).next);
  assert.ok(Math.abs(next - x.clock.now() - 6 * HOUR) < 2 * 60_000, String(next));

  // Cancelled: only that is left to be said.
  await x.wait(1000);
  x.mail([car({ start: at(30), end: at(90), isCancelled: true })], CARS);
  assert.deepEqual(holds([...first.keys, ...second.keys]), []);
  const third = await look(second.state);
  assert.deepEqual(third.keys, [`soon:${id}:${x.row(id).rev}`]);
  assert.equal((third.state as { next: number | null }).next, null);
  assert.deepEqual(holds([`soon:${id}:999`, 'car:nothing:pickup:x', 'other']), []);
});
