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

test('trips.gate: a restarted retry takes only confirmed leases, unread before drafts, once per try', (t) => {
  const x = tempStore(t);
  const now = x.clock.now();
  const shelf = { space: 'personal', extractor: 'booking' };
  const mail = { kind: 'mail' as const, accountId: 'acc_1', handles: [DESK], at: now };
  x.store.tx((tx) => {
    for (const ref of ['draft', 'missing', 'unread', 'exhausted'])
      putWaiting(tx, shelf, { ...mail, ref }, now);
    takeWaiting(tx, shelf, { by: 'original', most: 20, now });
    tx.prepare("UPDATE extracted_items SET pending_desks = ? WHERE ref = 'draft'").run([
      JSON.stringify([{ car: 'car', key: 'trip_desk:car', request: 'draft' }]),
    ]);
    tx.prepare("UPDATE extracted_items SET tries = 3 WHERE ref = 'exhausted'").run([]);
  });
  const retry = { of: 'original', refs: ['draft', 'unread', 'exhausted'] };
  const resume = () =>
    x.store.tx((tx) =>
      takeWaiting(tx, shelf, { by: 'retry', retry, most: 20, now: now + MINUTE }).map((w) => w.ref),
    );
  assert.deepEqual(resume(), ['unread', 'draft']);
  x.reopen();
  assert.deepEqual(resume(), ['unread', 'draft']);
  const rows = x.store.readTx((r) =>
    r.prepare('SELECT ref, state, tries FROM extracted_items ORDER BY ref').all(),
  );
  assert.deepEqual(
    rows.map((row) => [row['ref'], row['state'], row['tries']]),
    [
      ['draft', 'open', 2],
      ['exhausted', 'failed', 3],
      ['missing', 'open', 1],
      ['unread', 'open', 2],
    ],
  );
});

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
      takeWaiting(tx, shelf, {
        by: 'retry',
        retry: { of: 'first', refs: ['first', 'other', 'unread-1'] },
        most: 20,
        now: now + MINUTE,
      }).map((w) => w.ref),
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

const lateFlight = (x: TripsDaemon) =>
  booking(
    {
      kind: 'flight',
      provider: 'Blue Air',
      reference: 'QX7K2M',
      service: 'BA 212',
      startPlace: 'New York (JFK)',
      endPlace: 'Lisbon (LIS)',
      start: x.on(5, '12:00', 'America/New_York'),
      end: x.on(5, '21:15'),
    },
    'booking@mail.blueair.example',
  );

// Stop at a committed item, before the next request can be paid for.
async function interrupted(x: TripsDaemon, ready: () => boolean) {
  const { d } = x;
  const budget = Number(
    d.rows('SELECT per_day_micro FROM automations WHERE slug = ?', MAIL)[0]?.['per_day_micro'],
  );
  const setBudget = (amount: number) =>
    d.store.tx((tx) =>
      tx.prepare('UPDATE automations SET per_day_micro = ? WHERE slug = ?').run([amount, MAIL]),
    );
  const stop = d.store.onCommit(() => {
    if (!ready()) return;
    stop();
    setBudget(1);
  });
  await d.waited(MINUTE + 1000);
  await until('the booking run stopped at its budget', () => x.states(MAIL).includes('failed'));
  assert.equal(
    d.rows("SELECT id FROM runs WHERE state = 'out_of_budget' AND automation = ?", MAIL).length,
    1,
  );
  assert.deepEqual(x.drafts(), []);
  const before = x.place('message:mail', 'at');
  await d.waited(2 * MINUTE);
  await until(
    'the mailbox poll finished while waiting for budget',
    () => x.place('message:mail', 'at') > before,
  );
  assert.equal(x.states(MAIL).filter((state) => state === 'due').length, 1);
  return async () => {
    setBudget(budget);
    await x.looked();
    await x.looked();
  };
}

test('trips.gate: the clock recovers a folded unread cancellation before pickup without another mail', async (t) => {
  const x = await tripsDaemon(t);
  const rental = x.comes(car(x));
  const cancellation = x.comes(car(x, true), { at: rental.at + 2000 });
  const state = (ref: string) =>
    x.d.rows('SELECT state FROM extracted_items WHERE ref = ?', ref)[0]?.['state'];
  const resume = await interrupted(x, () => state(x.ref(rental)) === 'done');
  assert.ok(x.states(MAIL).includes('coalesced'));
  assert.equal(state(x.ref(cancellation)), 'open');
  assert.equal(x.asked.length, 1);
  const due = momentOf(x.on(5, '19:00')) - 24 * 60 * MINUTE;
  await until('the original pickup was scheduled', () => x.nextDue() === due);
  await resume();
  assert.equal(state(x.ref(cancellation)), 'done');
  assert.equal(x.asked.length, 2);
  assert.deepEqual(
    (await x.rowsOf()).map((r) => r.data['status']),
    ['cancelled'],
  );
  await until('the cancellation cleared the reminder', () => x.nextDue() === 0);
  await x.to(due);
  await x.quiet();
  assert.deepEqual(x.told(), []);
});

for (const folded of [false, true])
  test(`trips.desk: the clock restores one draft ${folded ? 'after deleting unrelated folded mail' : 'without new mail'}`, async (t) => {
    const x = await tripsDaemon(t, { only: [MAIL] });
    const { d } = x;
    x.comes(lateFlight(x));
    await x.looked();
    const unrelated = folded ? x.mail({ from: 'news@other.example', subject: 'Newsletter' }) : undefined;
    const rental = x.comes(car(x));
    const pending = () => d.rows("SELECT ref FROM extracted_items WHERE pending_desks <> '[]'");
    const resume = await interrupted(x, () => pending().length > 0);
    assert.deepEqual(x.states(MAIL), ['done', 'failed', ...(folded ? ['coalesced'] : []), 'due']);
    assert.deepEqual(
      pending().map((r) => r['ref']),
      [x.ref(rental)],
    );
    if (unrelated !== undefined) x.box.remove(unrelated.id);
    await resume();
    assert.ok(d.host.clock.now() < momentOf(x.on(5, '21:15')));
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

test('trips.desk: surviving folded mail cannot revive a deleted source of a pending draft', async (t) => {
  const x = await tripsDaemon(t, { only: [MAIL] });
  x.comes(car(x));
  await x.looked();
  const landing = x.comes(lateFlight(x));
  x.mail({ from: 'news@other.example', subject: 'Newsletter' });
  const resume = await interrupted(
    x,
    () => x.d.rows("SELECT ref FROM extracted_items WHERE pending_desks <> '[]'").length > 0,
  );
  assert.ok(x.states(MAIL).includes('coalesced'));
  x.box.remove(landing.id);
  await resume();
  assert.equal(x.states(MAIL).at(-1), 'gated_out');
  assert.equal(x.d.rows('SELECT id FROM runs WHERE automation = ?', MAIL).length, 2);
  assert.deepEqual(x.drafts(), []);
  // The rental mail still exists. A new intake after lease expiry cannot use it alone either.
  await x.aged();
  x.mail({ from: 'news@other.example', subject: 'Another newsletter' });
  await x.looked();
  assert.deepEqual(x.drafts(), []);
  assert.deepEqual(x.d.rows("SELECT ref FROM extracted_items WHERE pending_desks <> '[]'"), []);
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
