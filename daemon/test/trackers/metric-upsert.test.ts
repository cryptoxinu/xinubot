import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bounded, readAnswer, readLabels } from '../../src/tools/account-answers.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool } from '../support/tool-start.ts';
import { type TrackerLab, byHand, shippedTracker, trackerLab } from './support/lab.ts';

const collection = 'company-metrics';
const path = `work/${collection}`;
const key = { metric: 'revenue', period: 'December 2026' };
const draft = { ...key, value: 3.9, unit: 'EUR m', source: 'Books', as_of: '2026-12-31', status: 'draft' };
const source = 'msg-471';
const mail = (body = 'Revenue in December 2026 was 4.1 EUR m.') =>
  fakeTool('mail', {
    thread: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () =>
        readAnswer(
          {
            mails: [
              {
                ref: { account: 'work-mail', threadId: 'books', messageId: source },
                date: '2027-01-02T12:00:00Z',
                textBlock: 1,
              },
            ],
          },
          [bounded(`text of ${source}`, 'a mail', body)],
          readLabels('work', ['work-mail/books']),
        ),
    },
  });

async function importFigure(x: TrackerLab, thread: string): Promise<string> {
  await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
  const values = { value: 4.1, unit: draft.unit };
  const { value } = await x.use(thread, 'upsert', { collection, key, values, source });
  return value.proposals?.[0] ?? assert.fail('missing mail review');
}

test('metrics.upsert: a missed review cannot approve a draft over a same-revision mail correction', async (t) => {
  const x = await trackerLab(t, { tools: [mail()] });
  x.put(shippedTracker('work', collection));
  const thread = x.chat();
  // The client read proposals before the draft existed, then read the row before the mail arrived.
  assert.deepEqual(x.proposals(), []);
  await x.edit(byHand(draft), path);
  const [row] = x.records(collection);
  assert.ok(row);
  const at = { recordId: row.id, rev: row.rev };
  const correction = await importFigure(x, thread);
  const reviews = x.proposals();
  assert.equal(reviews.length, 2);
  const cards = x.openCards('proposal');
  for (const values of [{ status: 'approved' }, { ...draft, status: ' APPROVED ', value: 4 }])
    await assert.rejects(x.edit({ type: 'upsert', ...at, values }, path), codeIs('conflict'));
  assert.deepEqual(x.row(row.id), row);
  assert.equal(x.revisions(row.id).length, 1);
  assert.deepEqual(x.proposals(), reviews);
  assert.deepEqual(x.openCards('proposal'), cards);
  assert.deepEqual(x.port('metricClaims').approved('work'), []);

  await x.edit({ type: 'metric', ...at, proposalId: correction, decision: 'reject' }, path);
  await x.edit({ type: 'upsert', ...at, values: { status: 'approved' } }, path);
  assert.equal(x.port('metricClaims').approved('work')[0]?.value, draft.value);
});

test('metrics.upsert: mail arriving after the last empty review read blocks direct Change and Reject', async (t) => {
  const x = await trackerLab(t, { tools: [mail()] });
  x.put(shippedTracker('work', collection));
  const thread = x.chat();
  await x.edit(byHand(draft), path);
  const [original] = x.proposals();
  const [row] = x.records(collection);
  assert.ok(original && row);
  x.tx((tx) => x.port('proposals').lapse(tx, original.id));
  const at = { recordId: row.id, rev: row.rev };
  const change = { ...at, type: 'upsert', values: { as_of: '2027-01-02' } };
  const reject = { ...at, type: 'remove' };
  const page = await x.route('GET /proposals', {}, {}, { query: { state: 'open' } });
  assert.deepEqual(page['proposals'], []);
  const correction = await importFigure(x, thread);
  const cards = x.openCards('proposal');
  const history = x.revisions(row.id);
  for (const op of [change, reject, { ...at, type: 'upsert', values: { status: 'approved' } }]) {
    await assert.rejects(x.edit(op, path), { code: 'conflict', details: { reason: 'changed_since' } });
    assert.deepEqual(x.row(row.id), row);
    assert.deepEqual(x.revisions(row.id), history);
    assert.deepEqual(
      x.proposals().map((p) => p.id),
      [correction],
    );
    assert.deepEqual(x.openCards('proposal'), cards);
    assert.deepEqual(x.port('metricClaims').approved('work'), []);
  }
  await x.edit({ type: 'metric', ...at, proposalId: correction, decision: 'reject' }, path);
  assert.deepEqual(await x.edit(change, path), { id: row.id, rev: row.rev + 1, change: 'changed' });
  assert.deepEqual(await x.edit({ ...reject, rev: row.rev + 1 }, path), {
    id: row.id,
    rev: row.rev + 2,
    change: 'removed',
  });
});

test('metrics.upsert: two statements in one mail distinguish the first draft from its correction', async (t) => {
  const body = 'Revenue in December 2026 was 4.1 EUR m.\nRevenue in December 2026 was 4.2 EUR m.';
  const x = await trackerLab(t, { tools: [mail(body)] });
  const thread = x.chat();
  const original = await importFigure(x, thread);
  const [row] = x.records(collection);
  assert.ok(row);
  assert.deepEqual(row.data, { ...key, source });
  const values = { value: 4.2, unit: draft.unit };
  const { value } = await x.use(thread, 'upsert', { collection, key, source, values });
  const correction = value.proposals?.[0] ?? assert.fail('missing correction');
  const at = { recordId: row.id, rev: row.rev };
  const page = await x.route('GET /proposals', {}, {}, { query: { state: 'open' } });
  assert.partialDeepStrictEqual(page['proposals'], [
    { id: original, source: { metric: { ...at, correction: false, values: { source, value: 4.1 } } } },
    { id: correction, source: { metric: { ...at, correction: true, values: { source, value: 4.2 } } } },
  ]);
  const reject = { ...at, type: 'metric', decision: 'reject' };
  await assert.rejects(x.edit({ ...reject, proposalId: original }, path), codeIs('conflict'));
  assert.deepEqual(await x.edit({ ...reject, proposalId: correction }, path), {
    id: row.id,
    rev: row.rev,
    change: 'unchanged',
  });
  assert.deepEqual(x.row(row.id), row);
  assert.deepEqual(
    x.proposals().map((p) => p.id),
    [original],
  );
  assert.deepEqual(await x.edit({ ...reject, proposalId: original }, path), {
    id: row.id,
    rev: row.rev + 1,
    change: 'removed',
  });
});

test('metrics.upsert: a single mail review still owns the fields missing from the row', async (t) => {
  const x = await trackerLab(t, { tools: [mail()] });
  const thread = x.chat();
  const proposalId = await importFigure(x, thread);
  const [row] = x.records(collection);
  assert.ok(row);
  const at = { recordId: row.id, rev: row.rev };
  const values = { ...draft, status: 'approved' };
  await assert.rejects(x.edit({ type: 'upsert', ...at, values }, path), codeIs('conflict'));
  assert.deepEqual(x.row(row.id), row);
  await x.edit(
    { type: 'metric', ...at, proposalId, decision: 'change', values: { as_of: draft.as_of } },
    path,
  );
  assert.equal(x.row(row.id).data['value'], 4.1);
});

test('metrics.upsert: a legacy draft with no open review still accepts direct approval', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', collection));
  x.chat();
  await x.edit(byHand(draft), path);
  const [review] = x.proposals();
  assert.ok(review);
  x.tx((tx) => x.port('proposals').lapse(tx, review.id));
  const [row] = x.records(collection);
  assert.ok(row);
  const op = { type: 'upsert', recordId: row.id, rev: row.rev, values: { status: 'approved' } };
  assert.deepEqual(await x.edit(op, path), { id: row.id, rev: row.rev + 1, change: 'changed' });
  assert.equal(x.port('metricClaims').approved('work')[0]?.value, draft.value);
});
