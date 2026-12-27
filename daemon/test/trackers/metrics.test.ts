import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuestionCard } from '@xinu/proto';
import { bounded, readAnswer, readLabels } from '../../src/tools/account-answers.ts';
import { rest } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';
import { fakeTool } from '../support/tool-start.ts';
import { byHand, shippedTracker, trackerLab } from './support/lab.ts';

const collection = 'company-metrics';
const path = 'work/company-metrics';
const key = { metric: 'revenue', period: 'December 2026' };
const figure = { ...key, value: 3.9, unit: 'EUR m', as_of: '2026-12-31', status: 'approved' };
const where = (period: string) => [
  { field: 'metric', op: 'eq', value: 'revenue' },
  { field: 'period', op: 'eq', value: period },
];
const source = 'msg-471';
const upsert = { collection, key, values: { value: 4.1, unit: 'EUR m' }, source };
const mail = (date: string) =>
  fakeTool('mail', {
    thread: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () =>
        readAnswer(
          {
            mails: [source, 'msg-472'].map((messageId, i) => ({
              ref: { account: 'work-mail', threadId: 'books', messageId },
              date,
              textBlock: i + 1,
            })),
          },
          [
            bounded('text of msg-471', 'a mail', 'Revenue in December 2026 was 4.1 EUR m.'),
            bounded('text of msg-472', 'a mail', 'Revenue in December 2026 was 5.2 USD m.'),
          ],
          readLabels('work', ['work-mail/books']),
        ),
    },
  });

test('metrics.mail: only the named message supports a draft, and its protected fields wait together', async (t) => {
  const x = await trackerLab(t, { tools: [mail('2027-01-02T12:00:00Z')] });
  const thread = x.chat();
  await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
  for (const change of [
    { source: 'msg-47' },
    { source: 'books' },
    { values: { value: 5.2, unit: 'USD m' } },
    { values: { value: 4.1, unit: 'USD m' } },
    { key: { ...key, period: 'December 2025' } },
    { values: { ...upsert.values, source: 'some other mail' } },
  ])
    assert.equal(await x.refused(thread, 'upsert', { ...upsert, ...change }), 'invalid_argument: source');
  assert.equal(x.records(collection).length, 0);
  const { value } = await x.use(thread, 'upsert', upsert);
  const id = value.records?.[0]?.id ?? assert.fail();
  assert.deepEqual(x.row(id).data, { ...key, source });
  assert.equal(x.row(id).labels.untrusted, true);
  assert.equal(x.revisions(id)[0]?.evidence[0]?.ref, source);
  assert.equal(value.proposals?.length, 1);
  const op = { type: 'metric', recordId: id, rev: 1, proposalId: value.proposals?.[0] ?? assert.fail() };
  await x.edit({ ...op, decision: 'change', values: { as_of: figure.as_of } }, path);
  assert.deepEqual(x.row(id).data, {
    ...key,
    ...upsert.values,
    source,
    status: 'draft',
    as_of: figure.as_of,
  });
  for (const field of ['value', 'unit'])
    assert.ok(x.revisions(id)[1]?.evidence.some((e) => e.field === field && e.ref === source));
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
  const next = x.proposals().find((p) => p.body['recordId'] === id) ?? assert.fail();
  await x.edit({ ...op, rev: 2, proposalId: next.id, decision: 'approve' }, path);
  assert.equal(x.port('metricClaims').approved('work')[0]?.value, 4.1);
});

for (const newer of [true, false])
  test(`metrics.mail: a ${newer ? 'newer' : 'backfilled'} conflicting mail leaves the approved row intact`, async (t) => {
    const x = await trackerLab(t, { tools: [mail(newer ? '2027-01-02T12:00:00Z' : '2026-12-20T12:00:00Z')] });
    x.put(shippedTracker('work', collection));
    await x.edit(byHand(figure), path);
    const port = x.port('metricClaims');
    const claims = port.approved('work');
    const thread = x.chat();
    await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
    const { value } = await x.use(thread, 'upsert', upsert);
    assert.deepEqual(x.row(claims[0]?.recordId ?? assert.fail()).data, figure);
    assert.equal(port.approved('work').length, newer ? 0 : 1);
    const checked = port.check('work', 'Revenue was €3.9m in December 2026.', claims);
    assert.deepEqual(
      checked.open.map((o) => o.why),
      newer ? ['changed'] : [],
    );
    const all = await x.use(thread, 'query', { collection, includeDraft: true });
    const row = all.value.records?.[0] ?? assert.fail();
    assert.equal('quote' in row, !newer);
    assert.equal(row['stale'] === true, newer);
    const proposalId = value.proposals?.[0] ?? assert.fail();
    await x.edit({ type: 'metric', recordId: row.id, rev: row.rev, proposalId, decision: 'reject' }, path);
    assert.deepEqual(port.approved('work'), claims);
  });

test('metrics.mail: accepting a correction cannot reuse the previous approval or date', async (t) => {
  const x = await trackerLab(t, { tools: [mail('2027-01-02T12:00:00Z')] });
  x.put(shippedTracker('work', collection));
  await x.edit(byHand(figure), path);
  const thread = x.chat();
  await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
  const { value } = await x.use(thread, 'upsert', upsert);
  const recordId = value.records?.[0]?.id ?? assert.fail();
  const op = { type: 'metric', recordId, rev: 1, proposalId: value.proposals?.[0] ?? assert.fail() };
  await assert.rejects(x.edit({ ...op, decision: 'approve' }, path), codeIs('invalid_argument'));
  await x.edit({ ...op, decision: 'change', values: { value: 4.2 } }, path);
  assert.deepEqual(x.row(recordId).data, { ...key, ...upsert.values, value: 4.2, source, status: 'draft' });
  const proof = x.revisions(recordId)[1]?.evidence.find((e) => e.field === 'value');
  assert.equal(proof?.kind, 'owner');
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
});

test('metrics.mail: a decision against a past revision cannot overwrite an owner edit', async (t) => {
  const x = await trackerLab(t, { tools: [mail('2027-01-02T12:00:00Z')] });
  x.put(shippedTracker('work', collection));
  await x.edit(byHand(figure), path);
  const thread = x.chat();
  await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
  const { value } = await x.use(thread, 'upsert', upsert);
  const id = value.records?.[0]?.id ?? assert.fail();
  await x.edit({ type: 'upsert', recordId: id, rev: 1, values: { as_of: '2027-01-04' } }, path);
  const proposalId = value.proposals?.[0] ?? assert.fail();
  for (const rev of [1, 2])
    await assert.rejects(
      x.edit({ type: 'metric', recordId: id, rev, proposalId, decision: 'reject' }, path),
      codeIs('conflict'),
    );
  assert.equal(x.port('metricClaims').approved('work')[0]?.value, figure.value);
});

test('metrics.relative: the local calendar crosses the year, and a rolling interval stays open', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', collection));
  x.clock.set(Date.parse('2027-02-01T02:00:00Z') - x.clock.now());
  x.tx((tx) =>
    tx.prepare('UPDATE devices SET time_zone = ? WHERE id = ?').run(['America/Los_Angeles', DEVICE]),
  );
  await x.edit(byHand(figure), path);
  await x.edit(byHand({ ...figure, period: 'Q4 2026', value: 11, as_of: '2027-01-02' }), path);
  const thread = x.chat();
  await x.tell(thread, 'What did we earn?');
  const got = await x.use(thread, 'query', { collection, where: where('last month') });
  assert.deepEqual(
    got.value.records?.map((r) => r.data['period']),
    [key.period],
  );
  const check = (text: string) => x.port('metricClaims').check('work', text, []).open;
  assert.deepEqual(check('Revenue last month was €3.9m.'), []);
  assert.deepEqual(check('Revenue last quarter was €11m.'), []);
  assert.deepEqual(check('Revenue was €3.9m as of last month.'), []);
  assert.equal(check('Revenue this month was €3.9m.').length, 1);
  assert.equal(check('Revenue this quarter was €11m.').length, 1);
  assert.equal(check('Revenue this past month was €3.9m.').length, 1);
});

test('metrics.question: answering a missing-period question does not approve a figure or ask again', async (t) => {
  const x = await trackerLab(t);
  const thread = x.chat();
  const args = { collection, where: where('December 2026') };
  x.script.add(calls({ name: 'tool_call', args: { op: 'call', name: 'tracker', operation: 'query', args } }));
  const run = await x.ask(thread, 'What was our revenue in December?');
  assert.equal(x.run(run).needs, 'question');
  const card = x.store.readTx((r) =>
    r.prepare("SELECT id, body FROM cards WHERE run_id = ? AND kind = 'question'").get([run]),
  );
  const body = JSON.parse(String(card?.['body'])) as QuestionCard;
  assert.match(body.prompt, /revenue.*December 2026/i);
  x.script.add(says('No figure is approved.'));
  x.tx((tx) =>
    tx.updateCard(String(card?.['id']), {
      body: { ...body, answer: body.options?.[0] ?? assert.fail() },
      state: 'resolved',
      resolvedBy: DEVICE,
    }),
  );
  await rest();
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded');
  assert.deepEqual(x.records(collection), []);
});
