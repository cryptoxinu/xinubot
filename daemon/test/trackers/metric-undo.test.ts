import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { bounded, readAnswer, readLabels } from '../../src/tools/account-answers.ts';
import { fakeTool } from '../support/tool-start.ts';
import { type TrackerLab, byHand, shippedTracker, trackerLab } from './support/lab.ts';

const collection = 'company-metrics';
const path = 'work/company-metrics';
const key = { metric: 'revenue', period: 'December 2026' };
const source = 'msg-revised';
const values = { value: 4.1, unit: 'EUR m' };
const date = { as_of: '2027-01-02' };

async function figures(t: TestContext) {
  const mail = fakeTool('mail', {
    thread: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () =>
        readAnswer(
          {
            mail: {
              ref: { account: 'work-mail', threadId: 'books', messageId: source },
              date: '2027-01-02T12:00:00Z',
              textBlock: 1,
            },
          },
          [bounded('text of msg-revised', 'a mail', 'Revenue in December 2026 was 4.1 EUR m.')],
          readLabels('work', ['work-mail/books']),
        ),
    },
  });
  const x = await trackerLab(t, { tools: [mail] });
  x.put(shippedTracker('work', collection));
  const read = async () => {
    const thread = x.chat();
    await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
    const { value } = await x.use(thread, 'upsert', { collection, key, source, values });
    const row = value.records?.[0] ?? assert.fail();
    return {
      type: 'metric',
      recordId: row.id,
      rev: row.rev,
      proposalId: value.proposals?.[0] ?? assert.fail(),
    };
  };
  return { x, read };
}

async function correction(t: TestContext) {
  const { x, read } = await figures(t);
  x.chat();
  await x.edit(byHand({ ...key, value: 3.9, unit: values.unit, source: 'Books', as_of: '2026-12-31' }), path);
  const [row] = x.records(collection);
  const [draft] = x.proposals();
  assert.ok(row && draft);
  const op = { type: 'metric', recordId: row.id, rev: row.rev, proposalId: draft.id };
  await x.edit({ ...op, decision: 'approve' }, path);
  assert.equal(x.port('metricClaims').approved('work')[0]?.value, 3.9);
  const revised = await read();
  assert.equal(revised.recordId, row.id);
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
  return { x, revised };
}

async function blocked(x: TrackerLab, id: string) {
  const row = x.row(id);
  const history = x.revisions(id);
  const cards = x.openCards('proposal');
  assert.equal(cards.length, 1);
  const conflict = { code: 'conflict', details: { reason: 'figure_correction' } };
  await assert.rejects(x.undo(id, row.rev), conflict);
  await assert.rejects(
    x.route('POST /records/{id}/undo', { id }, { clientOpId: 'op', rev: row.rev, all: true }),
    conflict,
  );
  assert.deepEqual(x.row(id), row);
  assert.deepEqual(x.revisions(id), history);
  assert.deepEqual(x.openCards('proposal'), cards);
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
}

test('metrics.undo: newer mail survives undo of approval until the owner rejects the correction', async (t) => {
  const { x, revised } = await correction(t);
  await blocked(x, revised.recordId);
  await x.edit({ ...revised, decision: 'reject' }, path);
  await x.undo(revised.recordId, revised.rev);
  assert.equal(x.openCards('proposal').length, 1);
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
});

test('metrics.undo: undoing a mail correction cannot reinstate the previous approved quote', async (t) => {
  const { x, revised } = await correction(t);
  await x.edit({ ...revised, decision: 'change', values: date }, path);
  const id = revised.recordId;
  assert.deepEqual(x.row(id).data, { ...key, ...values, source, ...date, status: 'draft' });
  await blocked(x, id);
  const proposalId = x.proposals()[0]?.id ?? assert.fail();
  await x.edit({ ...revised, rev: x.row(id).rev, proposalId, decision: 'approve' }, path);
  assert.equal(x.port('metricClaims').approved('work')[0]?.value, values.value);
});

test('metrics.undo: replay in another chat reuses the restored mail review and leaves it actionable', async (t) => {
  const { x, read } = await figures(t);
  const first = await read();
  await x.edit({ ...first, decision: 'change', values: date }, path);
  const id = first.recordId;
  await x.undo(id, 2);
  const [restored] = x.proposals();
  assert.ok(restored);
  assert.notEqual(restored.id, first.proposalId);
  assert.equal(restored.body['metricRev'], 3);
  const replay = await read();
  assert.deepEqual(replay, { ...first, rev: 3, proposalId: restored.id });
  assert.deepEqual(x.proposals(), [restored]);
  assert.equal(x.openCards('proposal').length, 1);
  await x.edit({ ...replay, decision: 'change', values: date }, path);
  assert.deepEqual(x.row(id).data, { ...key, ...values, source, ...date, status: 'draft' });
});
