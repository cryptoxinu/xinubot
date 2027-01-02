import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Planner } from '../../src/runtime/planner.ts';
import { registerGate } from '../../src/scheduler/registries.ts';
import { BOOKING_GATE, bookingGate } from '../../src/trackers/booking-gate.ts';
import { listedFor } from '../../src/trackers/listed.ts';
import { noteRead } from '../../src/trackers/reading.ts';
import { reserve, spend, usage } from '../support/mandate-lab.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import { ACCOUNTS, Feed, byMail, triggersLab, watches } from '../support/triggers-lab.ts';

const shelf = { space: 'personal', extractor: 'booking' };
const mail = (itemId: string) => ({
  kind: 'mail',
  accountId: ACCOUNTS.mail,
  itemId,
  conversation: `thread-${itemId}`,
  at: 1000,
  authenticated: true,
  booking: true,
  participants: [{ handle: { kind: 'email', value: 'desk@example.com' } }],
});
const ref = (id: string) => `${ACCOUNTS.mail}/thread-${id}/${id}`;

async function interrupted(t: TestContext) {
  const feed = new Feed();
  const lab = await triggersLab(
    t,
    { 'message:mail': feed },
    {
      wire(h) {
        // Only the runtime planner applies the automation's per-run cap independently of its daily limit.
        h.provide('planner', new Planner({ store: () => h.store }));
        registerGate(
          BOOKING_GATE,
          bookingGate({
            store: () => h.store,
            home: () => h.port('homeRepo'),
            records: () => assert.fail('no record write'),
          }),
        );
      },
    },
  );
  await lab.make(
    watches('shop', byMail, {
      gate: { builtin: BOOKING_GATE, params: {} },
      prompt: 'Read bookings.',
      budget: { perRunMicro: 100_000, perDayMicro: 100_000 },
    }),
  );
  const { b } = lab;
  const read: string[] = [];
  b.worker.usual = (ctx) => {
    ctx.commit((tx) => void ctx.takeInputs(tx));
    // The first run can pay for one mail. Half the daily budget remains, below the priority mark,
    // but a reservation for the cancellation still needs more than that.
    const amount = read.length === 0 ? 50_000 : 60_000;
    const held = reserve(ctx, amount);
    if (!held.ok) return { state: 'out_of_budget', limit: held.limit };
    ctx.budget.settle(held.id, usage(amount));
    ctx.commit((tx) => {
      const item = listedFor(tx, ctx.run.id, 'booking', 'item-1');
      assert.ok(item);
      read.push(item.ref);
      noteRead(tx, shelf, item, { state: 'done', now: b.clock.now() });
    });
    if (read.length === 1) {
      const next = reserve(ctx, 60_000);
      assert.ok(!next.ok);
      return { state: 'out_of_budget', limit: next.limit };
    }
    return { state: 'succeeded' };
  };
  feed.add('rental', mail('a'));
  feed.add('cancel', mail('b'));
  await lab.tell('message:mail');
  assert.deepEqual(read, [ref('a')]);
  assert.deepEqual(lab.states(), ['failed', 'coalesced', 'due']);
  const restore = () =>
    b.tx((tx) => tx.prepare("UPDATE automations SET per_day_micro = 200000 WHERE slug = 'shop'").run([]));
  return { lab, feed, read, restore };
}

test('trips.gate: a refusal before sending delays the same retry without spending tries or repeating notices', async (t) => {
  const { lab, read, restore } = await interrupted(t);
  const retry = lab.all().at(-1)?.id;
  const delays = [1, 1, 2, 4, 8, 15, 15];
  for (const [n, minutes] of delays.entries()) {
    const due = lab.all().at(-1)?.dueAt ?? 0;
    assert.equal(due - lab.b.clock.now(), minutes * MINUTE);
    await lab.pass(minutes * MINUTE);
    assert.equal(lab.runs().length, n + 2);
    assert.equal(lab.all().at(-1)?.id, retry);
    assert.deepEqual(lab.states(), ['failed', 'coalesced', 'due']);
    assert.deepEqual(read, [ref('a')]);
    assert.equal(lab.stored().budgetHits, 1);
    assert.equal(lab.notices('automation_budget').length, 1);
    const run = lab.b.read((r) =>
      r
        .prepare(
          'SELECT state_reason, spent_micro FROM runs WHERE occurrence_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get([retry ?? '']),
    );
    assert.deepEqual([run?.['state_reason'], run?.['spent_micro']], ['automation.no_request', 0]);
    const row = lab.b.read((r) =>
      r.prepare('SELECT tries, listed_by FROM extracted_items WHERE ref = ?').get([ref('b')]),
    );
    assert.deepEqual([row?.['tries'], row?.['listed_by']], [2, retry]);
  }
  restore();
  await lab.pass((lab.all().at(-1)?.dueAt ?? 0) - lab.b.clock.now());
  assert.deepEqual(read, [ref('a'), ref('b')]);
  assert.deepEqual(lab.states(), ['failed', 'coalesced', 'nothing_to_do']);
});

test('trips.gate: a follow-up that spent money ends at its budget again, is told once for both, and nothing is held', async (t) => {
  const { lab, restore } = await interrupted(t);
  assert.equal(lab.stored().budgetHits, 1);
  restore();
  lab.b.worker.next.push((ctx) => {
    ctx.commit((tx) => void ctx.takeInputs(tx));
    spend(ctx, 50_000);
    const next = reserve(ctx, 60_000);
    assert.ok(!next.ok);
    return { state: 'out_of_budget', limit: next.limit };
  });
  await lab.pass(MINUTE);
  assert.deepEqual(lab.states(), ['failed', 'coalesced', 'failed']);
  const retryRunId = lab.all().at(-1)?.runId;
  assert.ok(retryRunId);
  const { state, stateReason, spentMicro } = lab.b.run(retryRunId);
  assert.deepEqual([state, stateReason, spentMicro], ['out_of_budget', 'run', 50_000]);
  assert.equal(lab.stored().budgetHits, 2);
  assert.deepEqual(
    lab.stored().holds.map((h) => h.cause),
    [],
  );
  assert.equal(lab.notices('automation_budget').length, 1);
  assert.equal(lab.runs().length, 2);
});

test('trips.gate: a folded cancellation follows confirmed moves across a refused reservation', async (t) => {
  const { lab, feed, read, restore } = await interrupted(t);
  feed.confirm = () => Promise.resolve({ keys: ['cancel'], as: { cancel: mail('new') } });
  await lab.pass(MINUTE);
  assert.equal(lab.runs().length, 2);
  feed.confirm = () => Promise.resolve({ keys: ['cancel'], as: { cancel: mail('restored') } });
  restore();
  await lab.pass((lab.all().at(-1)?.dueAt ?? 0) - lab.b.clock.now());
  assert.deepEqual(read, [ref('a'), ref('restored')]);
  const rows = lab.b.read((r) => r.prepare('SELECT ref, state FROM extracted_items ORDER BY n').all());
  assert.deepEqual(
    rows.map((row) => [row['ref'], row['state']]),
    [
      [ref('a'), 'done'],
      [ref('restored'), 'done'],
    ],
  );
});

test('trips.gate: a moved sibling cannot stand in for a deleted cancellation', async (t) => {
  const { lab, feed, read, restore } = await interrupted(t);
  feed.confirm = () => Promise.resolve({ keys: ['rental'], as: { rental: mail('new') } });
  restore();
  await lab.pass(MINUTE);
  assert.deepEqual(read, [ref('a')]);
  assert.equal(lab.runs().length, 1);
  assert.equal(lab.states().at(-1), 'gated_out');
});

test('trips.gate: two confirmations naming the same replacement cannot transfer either lease', async (t) => {
  const { lab, feed, read, restore } = await interrupted(t);
  feed.confirm = (_, keys) => Promise.resolve({ keys, as: { rental: mail('new'), cancel: mail('new') } });
  restore();
  await lab.pass(MINUTE);
  assert.deepEqual(read, [ref('a')]);
  assert.equal(lab.states().at(-1), 'gated_out');
  const rows = lab.b.read((r) => r.prepare('SELECT ref FROM extracted_items ORDER BY n').all());
  assert.deepEqual(
    rows.map((row) => row['ref']),
    [ref('a'), ref('b')],
  );
});
