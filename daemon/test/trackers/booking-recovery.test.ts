import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putWaiting, takeWaiting } from '../../src/trackers/reading.ts';
import { momentOf } from '../../src/trackers/values.ts';
import { until } from '../support/model-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import { type TripsDaemon, WROTE, booking, tripsDaemon } from '../support/trips-daemon.ts';

const DESK = 'desk@suncars.example';
const MAIL = 'booking-mail';
const MINUTE = 60_000;

test('trips.desk: recovery takes only its own unfinished work and intake still stops at 200 unread', (t) => {
  const x = tempStore(t);
  const now = x.clock.now();
  const shelf = { space: 'personal', extractor: 'booking' };
  const mail = { kind: 'mail' as const, accountId: 'acc_1', handles: [DESK], at: now };
  x.store.tx((tx) => {
    for (const by of ['first', 'other']) {
      putWaiting(tx, shelf, { ...mail, ref: by }, now);
      takeWaiting(tx, shelf, { by, most: 1, now });
      tx.prepare('UPDATE extracted_items SET pending_desks = ? WHERE ref = ?').run([
        JSON.stringify([{ car: by, key: `trip_desk:${by}`, request: by }]),
        by,
      ]);
    }
    for (let n = 0; n < 201; n++) putWaiting(tx, shelf, { ...mail, ref: `unread-${n}` }, now);
  });
  const recover = () =>
    x.store.tx((tx) =>
      takeWaiting(tx, shelf, { by: 'retry', retryOf: 'first', most: 20, now: now + MINUTE }).map(
        (w) => w.ref,
      ),
    );
  assert.deepEqual(recover(), ['first']);
  x.reopen();
  assert.deepEqual(recover(), ['first']);
  const counts = x.store.readTx((r) =>
    r
      .prepare(
        "SELECT count(*) AS total, sum(tries) AS tries FROM extracted_items WHERE pending_desks = '[]'",
      )
      .get(),
  );
  assert.deepEqual([counts?.['total'], counts?.['tries']], [200, 0]);
  const next = x.store.tx((tx) => takeWaiting(tx, shelf, { by: 'next', most: 20, now: now + 60 * MINUTE }));
  assert.equal(next.length, 20);
  assert.ok(next.every((w) => w.ref.startsWith('unread-')));
});

const car = (x: TripsDaemon, cancelled = false) =>
  booking(
    {
      kind: 'car',
      provider: 'Sun Cars',
      reference: 'SC9921',
      startPlace: 'Lisbon Airport',
      start: x.on(5, '19:00'),
      end: x.on(8, '10:00'),
      hours: '08:00 - 20:00',
      cancelled,
    },
    DESK,
  );

test('trips.desk: after the budget runs out the clock alone brings back one draft for review', async (t) => {
  const x = await tripsDaemon(t, { only: [MAIL] });
  const { d } = x;
  const lands = x.on(5, '21:15');
  x.comes(
    booking(
      {
        kind: 'flight',
        provider: 'Blue Air',
        reference: 'QX7K2M',
        service: 'BA 212',
        startPlace: 'New York (JFK)',
        endPlace: 'Lisbon (LIS)',
        start: x.on(5, '12:00', 'America/New_York'),
        end: lands,
      },
      'booking@mail.blueair.example',
    ),
  );
  await x.looked();
  const pending = () => d.rows("SELECT ref FROM extracted_items WHERE pending_desks <> '[]'");
  const budget = Number(
    d.rows('SELECT per_day_micro FROM automations WHERE slug = ?', MAIL)[0]?.['per_day_micro'],
  );
  const setBudget = (amount: number) =>
    d.store.tx((tx) =>
      tx.prepare('UPDATE automations SET per_day_micro = ? WHERE slug = ?').run([amount, MAIL]),
    );
  // The extraction has committed. The next model request cannot be paid for.
  const stop = d.store.onCommit(() => {
    if (pending().length === 0) return;
    stop();
    setBudget(1);
  });
  const rental = x.comes(car(x));
  await d.waited(MINUTE + 1000);
  await until('the booking run stopped at its budget', () => x.states(MAIL).includes('failed'));
  assert.equal(
    d.rows("SELECT id FROM runs WHERE state = 'out_of_budget' AND automation = ?", MAIL).length,
    1,
  );
  assert.deepEqual(
    pending().map((r) => r['ref']),
    [x.ref(rental)],
  );
  assert.deepEqual(x.drafts(), []);
  await d.waited(2 * MINUTE);
  assert.deepEqual(x.states(MAIL), ['done', 'failed', 'due']);
  setBudget(budget);
  await d.waited(2 * MINUTE);
  await x.quiet();
  await d.waited(2 * MINUTE);
  await x.quiet();
  assert.ok(d.host.clock.now() < momentOf(lands));
  assert.equal(x.asked.length, 2);
  assert.deepEqual(pending(), []);
  assert.deepEqual(
    x.drafts().map((draft) => [draft.text, draft.recipients.map((r) => r.handle)]),
    [[WROTE, [DESK]]],
  );
  assert.deepEqual(
    d.rows('SELECT state FROM drafts').map((r) => r['state']),
    ['open'],
  );
  assert.deepEqual([x.mails.taken, x.mails.writes(), d.rows('SELECT id FROM actions')], [[], [], []]);
});

test('trips.desk: 200 pending drafts leave room for a new cancellation', async (t) => {
  const x = await tripsDaemon(t, { only: [MAIL] });
  x.comes(car(x));
  await x.looked();
  const now = x.d.host.clock.now();
  x.d.store.tx((tx) => {
    const put = tx.prepare(
      `INSERT INTO extracted_items (space, extractor, ref, kind, content, account_id, at, state, created_at,
         listed_at, listed_by, tries, pending_desks)
       VALUES ('personal', 'booking', ?, 'mail', ?, ?, ?, 'open', ?, ?, 'earlier', 3, ?)`,
    );
    for (let n = 0; n < 200; n++) {
      const pending = [{ car: `car-${n}`, key: `trip_desk:${n}`, request: `request-${n}` }];
      put.run([`${x.account}/t/${n}`, `digest-${n}`, x.account, now, now, now, JSON.stringify(pending)]);
    }
  });
  const cancellation = x.comes(car(x, true));
  await x.looked();
  assert.equal(
    x.d.rows('SELECT state FROM extracted_items WHERE ref = ?', x.ref(cancellation))[0]?.['state'],
    'done',
  );
  assert.deepEqual(
    (await x.rowsOf()).map((r) => r.data['status']),
    ['cancelled'],
  );
  assert.equal(x.d.rows("SELECT ref FROM extracted_items WHERE pending_desks <> '[]'").length, 200);
  assert.deepEqual(x.drafts(), []);
});
