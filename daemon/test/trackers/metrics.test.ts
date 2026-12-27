import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuestionCard } from '@xinu/proto';
import { bounded, readAnswer, readLabels } from '../../src/tools/account-answers.ts';
import { rest } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';
import { fakeTool } from '../support/tool-start.ts';
import { type TrackerLab, byHand, shippedTracker, trackerLab } from './support/lab.ts';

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

test('metrics.mail: a newer correction blocks the original card until rejected, leaving the owner draft intact', async (t) => {
  const x = await trackerLab(t, { tools: [mail('2027-01-02T12:00:00Z')] });
  x.put(shippedTracker('work', collection));
  const thread = x.chat();
  const draft = { ...figure, status: 'draft', source: 'Books' };
  await x.edit(byHand(draft), path);
  const [row] = x.records(collection);
  const [original] = x.proposals();
  assert.ok(row && original);
  const cards = x.openCards('proposal');
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.body['proposalId'], original.id);
  const op = { type: 'metric', recordId: row.id, rev: row.rev, proposalId: original.id };
  await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
  const { value } = await x.use(thread, 'upsert', upsert);
  const correction = value.proposals?.[0] ?? assert.fail();
  assert.notEqual(correction, original.id);
  const approve = { ...op, decision: 'approve' };
  await assert.rejects(x.edit(approve, path), codeIs('conflict'));
  assert.deepEqual(x.port('metricClaims').approved('work'), []);
  assert.deepEqual(
    x.proposals().map((p) => p.id),
    [original.id, correction],
  );
  assert.deepEqual(await x.edit({ ...op, proposalId: correction, decision: 'reject' }, path), {
    id: row.id,
    rev: row.rev,
    change: 'unchanged',
  });
  assert.deepEqual(x.row(row.id), row);
  assert.deepEqual(x.proposals(), [original]);
  assert.deepEqual(x.openCards('proposal'), cards);
  assert.deepEqual((await x.use(thread, 'upsert', upsert)).value.proposals, []);
  await x.edit(approve, path);
  assert.deepEqual(x.row(row.id).data, { ...draft, status: 'approved' });
});

test('metrics.mail: replaying a rejected message in another run creates neither a row nor a card', async (t) => {
  const x = await trackerLab(t, { tools: [mail('2027-01-02T12:00:00Z')] });
  const first = x.chat();
  await x.does(first, 'Check the books.', ['mail', { op: 'thread' }]);
  const { value } = await x.use(first, 'upsert', upsert);
  const row = value.records?.[0] ?? assert.fail();
  const proposalId = value.proposals?.[0] ?? assert.fail();
  const op = { type: 'metric', recordId: row.id, rev: row.rev, proposalId, decision: 'reject' };
  await x.edit(op, path);
  const removed = x.row(row.id);
  assert.ok(removed.deletedAt !== null);
  const next = x.chat();
  await x.does(next, 'Read the books again.', ['mail', { op: 'thread' }]);
  const replay = await x.use(next, 'upsert', upsert);
  assert.deepEqual(replay.value.records, []);
  assert.deepEqual(replay.value.proposals, []);
  assert.deepEqual(x.records(collection), [removed]);
  assert.deepEqual(x.openCards('proposal'), []);
  const other = await x.use(next, 'upsert', {
    collection,
    key,
    source: 'msg-472',
    values: { value: 5.2, unit: 'USD m' },
  });
  assert.equal(other.value.proposals?.length, 1);
  assert.equal(x.records(collection).filter((r) => r.deletedAt === null).length, 1);
});

test('metrics.mail: undo of rejection restores the protected fields from the original card', async (t) => {
  const x = await trackerLab(t, { tools: [mail('2027-01-02T12:00:00Z')] });
  const thread = x.chat();
  await x.does(thread, 'Check the books.', ['mail', { op: 'thread' }]);
  const { value } = await x.use(thread, 'upsert', upsert);
  const row = value.records?.[0] ?? assert.fail();
  const proposalId = value.proposals?.[0] ?? assert.fail();
  const op = { type: 'metric', recordId: row.id, rev: row.rev, proposalId };
  await x.edit({ ...op, decision: 'reject' }, path);
  await x.undo(row.id, 2);
  const [fresh, ...others] = x.proposals();
  assert.ok(fresh);
  assert.deepEqual(others, []);
  assert.notEqual(fresh.id, proposalId);
  assert.equal(fresh.body['metricRev'], 3);
  await x.edit(
    { ...op, proposalId: fresh.id, rev: 3, decision: 'change', values: { as_of: figure.as_of } },
    path,
  );
  assert.deepEqual(x.row(row.id).data, {
    ...key,
    ...upsert.values,
    source,
    as_of: figure.as_of,
    status: 'draft',
  });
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

/** The bot looks for this figure so many times in one run, and then says something. */
function looks(x: TrackerLab, times: number, period = 'December 2026', metric = 'revenue'): void {
  const args = {
    collection,
    where: [
      { field: 'metric', op: 'eq', value: metric },
      { field: 'period', op: 'eq', value: period },
    ],
  };
  const call = { name: 'tool_call', args: { op: 'call', name: 'tracker', operation: 'query', args } };
  for (let i = 0; i < times; i++) x.script.add(calls(call));
}
async function answers(x: TrackerLab, run: string, answer: string): Promise<void> {
  const [card, ...more] = x.openCards('question');
  assert.ok(card !== undefined && more.length === 0);
  x.tx((tx) =>
    tx.updateCard(card.id, {
      body: { ...card.body, answer } as QuestionCard,
      state: 'resolved',
      resolvedBy: DEVICE,
    }),
  );
  await rest();
  await x.settled(run);
}
const asked = (x: TrackerLab): number => x.count("SELECT count(*) FROM cards WHERE kind = 'question'");

for (const answer of ['Leave it out', 'Check again'])
  test(`metrics.question: "${answer}" holds for the run, however the same period is written`, async (t) => {
    const x = await trackerLab(t);
    x.clock.set(Date.parse('2027-01-15T12:00:00Z') - x.clock.now());
    looks(x, 2);
    looks(x, 1, 'last month');
    looks(x, 1, 'Dec 2026', 'Revenue');
    x.script.add(says('No figure is approved.'));
    const run = await x.ask(x.chat(), 'What was our revenue in December?');
    await answers(x, run, answer);
    assert.equal(x.run(run).state, 'succeeded');
    assert.equal(asked(x), 1);
  });

test('metrics.question: another figure is another question, and another run asks for itself', async (t) => {
  const x = await trackerLab(t);
  looks(x, 1);
  looks(x, 1, 'November 2026');
  x.script.add(says('No figure is approved.'));
  const run = await x.ask(x.chat(), 'What was our revenue in December and in November?');
  await answers(x, run, 'Leave it out');
  assert.equal(x.run(run).needs, 'question');
  await answers(x, run, 'Leave it out');
  assert.equal(asked(x), 2);

  looks(x, 1);
  const next = await x.ask(x.chat(), 'What was our revenue in December?');
  assert.equal(x.run(next).needs, 'question');
  assert.equal(asked(x), 3);
  // While that one waits for its word, nobody asks the owner the same in another conversation.
  looks(x, 1);
  x.script.add(says('You have a question about it.'));
  const third = await x.ask(x.chat(), 'And what was our revenue in December?');
  await x.settled(third);
  assert.equal(x.run(third).state, 'succeeded');
  assert.equal(asked(x), 3);
});
