import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { validateTrackerEditRequest } from '@xinu/proto/validators';
import { DEVICE, codeIs } from '../support/temp-store.ts';
import { type TrackerLab, byHand, shippedTracker, trackerLab } from './support/lab.ts';

const collection = 'company-metrics';
const path = 'work/company-metrics';
const key = { metric: 'revenue', period: 'December 2026' };
const fields = { ...key, value: 3.9, unit: 'EUR m', source: 'Books', as_of: '2026-12-31' };
const approved = { ...fields, status: 'approved' };

function idOf(value: JsonObject, field = 'id'): string {
  const id = value[field];
  assert.ok(typeof id === 'string');
  return id;
}

async function review(
  x: TrackerLab,
  id: string,
  rev: number,
  values: JsonObject,
  correction = false,
): Promise<string> {
  const [card, ...others] = x.openCards('proposal').filter((c) => c.body['recordId'] === id);
  assert.ok(card);
  assert.deepEqual(others, []);
  assert.equal(card.body['metricRev'], rev);
  assert.equal(card.body['items'], undefined);
  const proposalId = idOf(card.body, 'proposalId');
  const page = await x.route('GET /proposals', {}, {}, { query: { state: 'open' } });
  const proposal = (page['proposals'] as JsonObject[]).find((p) => p['id'] === proposalId);
  assert.equal(proposal?.['target'], path);
  assert.deepEqual((proposal?.['source'] as JsonObject)['metric'], { recordId: id, rev, values, correction });
  return proposalId;
}

test('metrics.review: the card for a bot draft follows sparse edits until explicit owner approval', async (t) => {
  const x = await trackerLab(t);
  const thread = x.chat();
  await x.tell(thread, 'Check the books.');
  const values = { value: fields.value, unit: fields.unit, source: fields.source };
  const { value } = await x.use(thread, 'upsert', { collection, key, values });
  const id = value.records?.[0]?.id ?? assert.fail();
  const proposalId = await review(x, id, 1, { ...fields, as_of: null });
  assert.deepEqual(value.proposals, [proposalId]);
  const op = { type: 'metric', recordId: id, rev: 1, proposalId, decision: 'approve' };
  assert.ok(validateTrackerEditRequest({ clientOpId: 'op', op }));
  assert.ok(!validateTrackerEditRequest({ clientOpId: 'op', op: { ...op, rev: 0 } }));
  await assert.rejects(x.accept(proposalId), codeIs('invalid_argument'));
  await assert.rejects(x.reject(proposalId), codeIs('invalid_argument'));
  await assert.rejects(x.edit(op, path), codeIs('invalid_argument'));
  await assert.rejects(x.edit({ ...op, values: { as_of: fields.as_of } }, path), codeIs('invalid_argument'));
  const change = { ...op, decision: 'change' };
  for (const edits of [{}, { status: 'approved' }, { as_of: '2026-02-30' }])
    await assert.rejects(x.edit({ ...change, values: edits }, path), codeIs('invalid_argument'));
  assert.equal(x.row(id).rev, 1);
  assert.equal(await review(x, id, 1, { ...fields, as_of: null }), proposalId);
  const edited = await x.edit({ ...change, values: { as_of: fields.as_of } }, path);
  assert.deepEqual(edited, { id, rev: 2, change: 'changed' });
  assert.deepEqual(x.row(id).data, { ...fields, status: 'draft' });
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
  const next = await review(x, id, 2, fields);
  assert.notEqual(next, proposalId);
  await assert.rejects(x.edit({ ...op, rev: 2 }, path), codeIs('conflict'));
  await assert.rejects(x.edit({ ...op, proposalId: next }, path), codeIs('conflict'));
  const approve = { ...op, proposalId: next, rev: 2 };
  assert.deepEqual(await x.edit(approve, path), { id, rev: 3, change: 'changed' });
  assert.deepEqual(x.row(id).data, approved);
  assert.equal(x.port('metricClaims').approved('work')[0]?.value, fields.value);
  assert.equal(x.revisions(id).at(-1)?.deviceId, DEVICE);
  assert.deepEqual(x.openCards('proposal'), []);
  await assert.rejects(x.edit(approve, path), codeIs('conflict'));
});

test('metrics.review: one replacement card merges the proposed fields and leaves the approved row on rejection', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', collection));
  const thread = x.chat();
  await x.tell(thread, 'Double check the books.');
  const id = idOf(await x.edit(byHand(approved), path));
  const values = { value: 4.1, source: 'Revised books' };
  const { value } = await x.use(thread, 'upsert', { collection, key, values });
  const proposalId = await review(x, id, 1, { ...fields, ...values, as_of: null }, true);
  assert.deepEqual(value.proposals, [proposalId]);
  const op = { type: 'metric', recordId: id, rev: 1, proposalId, decision: 'reject' };
  assert.deepEqual(await x.edit(op, path), { id, rev: 1, change: 'unchanged' });
  assert.deepEqual(x.row(id).data, approved);
  assert.equal(x.revisions(id).length, 1);
  assert.deepEqual(x.openCards('proposal'), []);
  await assert.rejects(x.edit(op, path), codeIs('conflict'));
});

test('metrics.review: rejecting a draft removes only that revision, on an owner device', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', collection));
  x.chat();
  const id = idOf(await x.edit(byHand(fields), path));
  const other = idOf(await x.edit(byHand({ ...fields, period: '2025' }), path));
  const proposalId = await review(x, id, 1, fields);
  const op = { type: 'metric', recordId: id, rev: 1, proposalId, decision: 'reject' };
  await assert.rejects(x.edit({ ...op, recordId: other }, path), codeIs('conflict'));
  const pairedBy = (by: string | null): void =>
    x.tx((tx) => {
      tx.prepare('UPDATE devices SET let_in_by = ?, vouched_at = NULL WHERE id = ?').run([by, DEVICE]);
    });
  pairedBy('dev_other');
  await assert.rejects(x.edit(op, path), codeIs('policy_blocked'));
  pairedBy(null);
  assert.deepEqual(await x.edit(op, path), { id, rev: 2, change: 'removed' });
  assert.ok(x.row(id).deletedAt !== null);
  assert.equal(x.row(other).deletedAt, null);
  await review(x, other, 1, { ...fields, period: '2025' });
});

test('metrics.review: undoing approval offers the restored draft once at its new revision', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', collection));
  x.chat();
  const recordId = idOf(await x.edit(byHand(fields), path));
  const proposalId = await review(x, recordId, 1, fields);
  const op = { type: 'metric', recordId, rev: 1, proposalId, decision: 'approve' };
  await x.edit(op, path);
  assert.deepEqual(await x.undo(recordId, 2), { id: recordId, rev: 3, change: 'changed' });
  assert.deepEqual(x.row(recordId).data, fields);
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
  const fresh = await review(x, recordId, 3, fields);
  assert.notEqual(fresh, proposalId);
  await assert.rejects(x.edit({ ...op, rev: 3 }, path), codeIs('conflict'));
  await x.edit({ ...op, rev: 3, proposalId: fresh }, path);
  assert.deepEqual(x.row(recordId).data, approved);
  assert.deepEqual(x.openCards('proposal'), []);
});

test('metrics.review: a legacy field acceptance can only prepare a draft for review', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', collection));
  const threadId = x.chat();
  const id = idOf(await x.edit(byHand(approved), path));
  const ask = {
    recordId: id,
    field: 'value',
    before: 3.9,
    after: 4.1,
    origin: 'agent',
    evidence: [{ kind: 'text', ref: 'books', digest: '', observedAt: x.clock.now(), field: 'value' }],
    labels: { private: true, untrusted: false, privateSources: [], spaces: ['work'] },
  };
  const old = x.propose({
    kind: 'tracker_field',
    target: path,
    diff: 'Change revenue to 4.1',
    source: { threadId, records: [id] },
    change: { space: 'work', collection, asks: [ask] },
    same: 'legacy',
    origin: 'agent',
    tainted: false,
  });
  await x.accept(old);
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
  assert.equal(x.row(id).data['status'], 'draft');
  await review(x, id, 2, { ...fields, value: 4.1, as_of: null });
});
