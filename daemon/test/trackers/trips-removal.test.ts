import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeSchema } from '../../src/trackers/schema.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { tripOf } from '../../src/trackers/trip-card.ts';
import { type TripsLab, CARS, car, flight, tripsLab } from './support/trips-lab.ts';

function show(x: TripsLab, threadId = x.tripThread): string {
  const { trip } = x.segment('car');
  return x.tx((tx) => {
    const { card, labels } = tripOf(tx, 'personal', trip) ?? assert.fail();
    return tx.putCard({ threadId, kind: 'trip', body: card, labels, createdBy: 'bot' });
  });
}

test('trips.remove: even in a clean chat a writer cannot remove a booking', async (t) => {
  const x = await tripsLab(t);
  x.mail([car()], CARS);
  const { id } = x.segment('car');
  const card = show(x);
  const before = x.row(id);
  const talk = x.chat({ space: 'personal' });
  await x.tell(talk, 'Show me my plans.');
  const args = { collection: 'trips', recordId: id, reason: 'The car is no longer needed.' };
  assert.equal(await x.refused(talk, 'remove', args), 'policy_blocked: booking');
  assert.deepEqual(x.row(id), before);
  assert.equal(x.revisions(id).length, 1);
  assert.equal(x.openCards('trip')[0]?.id, card);
});

test('trips.undo_remove: the last segment gets a fresh card only where it was shown', async (t) => {
  const x = await tripsLab(t);
  x.mail([car()], CARS);
  const { id, rev, trip } = x.segment('car');
  const other = x.chat({ space: 'personal' });
  const closed = x.chat({ space: 'personal' });
  const first = show(x);
  show(x, other);
  const old = show(x, closed);
  x.tx((tx) => tx.updateCard(old, { state: 'superseded' }));
  const dismissed = show(x, closed);
  x.tx((tx) => tx.updateCard(dismissed, { state: 'dismissed' }));

  await x.edit({ type: 'remove', recordId: id, rev }, 'personal/trips');
  assert.deepEqual(x.segments(), []);
  assert.deepEqual(x.openCards('trip'), []);
  await x.undo(id, rev + 1);
  assert.equal(x.segment('car').id, id);
  const restored = x.store.readTx((r) =>
    r.prepare("SELECT id, thread_id, body, labels FROM cards WHERE kind = 'trip' AND state = 'open'").all(),
  );
  assert.deepEqual(restored.map((row) => row['thread_id']).sort(), [x.tripThread, other].sort());
  const now = x.store.readTx((r) => tripOf(r, 'personal', trip)) ?? assert.fail();
  assert.equal(now.labels.untrusted, true);
  for (const row of restored) {
    assert.notEqual(row['id'], first);
    assert.deepEqual(JSON.parse(String(row['body'])), now.card);
    assert.deepEqual(JSON.parse(String(row['labels'])), now.labels);
  }
});

test('trips.undo_remove: another booking with the same trip name does not inherit the old card', async (t) => {
  const x = await tripsLab(t);
  x.mail([car()], CARS);
  const first = x.segment('car');
  show(x);
  await x.edit({ type: 'remove', recordId: first.id, rev: first.rev }, 'personal/trips');
  x.mail([car({ reference: 'SC7722' })], CARS);
  const { id, rev, trip } = x.segment('car');
  assert.equal(trip, first.trip);
  assert.notEqual(id, first.id);
  await x.edit({ type: 'remove', recordId: id, rev }, 'personal/trips');
  await x.undo(id, rev + 1);
  assert.equal(x.segment('car').id, id);
  assert.deepEqual(x.openCards('trip'), []);
});

test('trips.undo_remove: a chat that lost access gets no replacement card', async (t) => {
  const x = await tripsLab(t);
  x.mail([car()], CARS);
  const { id, rev } = x.segment('car');
  show(x, x.chat({ space: 'personal', bot: 'elsewhere' }));
  await x.edit({ type: 'remove', recordId: id, rev }, 'personal/trips');
  const template = shippedTemplates().find((s) => s.slug === 'trips') ?? assert.fail();
  x.put({ 'spaces/personal/trackers/trips.yaml': writeSchema({ ...template, private: true }) });
  await x.undo(id, rev + 1);
  assert.equal(x.segment('car').id, id);
  assert.deepEqual(x.openCards('trip'), []);
});

test('trips.undo_remove: undo of a whole change refreshes a surviving card in place', async (t) => {
  const x = await tripsLab(t);
  x.mail([flight(), car()], CARS);
  const { id, rev } = x.segment('car');
  const card = show(x);
  const before = x.openCards('trip');
  await x.edit({ type: 'remove', recordId: id, rev }, 'personal/trips');
  assert.equal(x.openCards('trip')[0]?.id, card);
  assert.notDeepEqual(x.openCards('trip'), before);
  await x.route('POST /records/{id}/undo', { id }, { clientOpId: 'op', rev: rev + 1, all: true });
  assert.deepEqual(x.openCards('trip'), before);
});
