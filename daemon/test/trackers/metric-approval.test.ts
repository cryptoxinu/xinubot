import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  Inbox,
  JsonObject,
  ProposalsPage,
  RecordHistoryAnswer,
  RecordWritten,
  ThreadEventsPage,
  TrackerPage,
} from '@xinu/proto';
import { calls } from '../documents/support/talk.ts';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { says } from '../support/loop-lab.ts';
import { mailDaemon } from '../support/mail-daemon.ts';
import { ACK, inbox } from '../support/newcomers.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { threadOf } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const collection = 'company-metrics';
const page = `/trackers/work/${collection}`;
const key = { metric: 'revenue', period: 'December 2024' };
const unit = 'EUR m';

async function rowOn(device: ScriptedDevice) {
  const { rows } = (await device.call('GET', page)) as unknown as TrackerPage;
  assert.equal(rows.length, 1);
  return rows[0] ?? assert.fail('missing figure');
}

/** Read what the tracker actually gave the model in a new conversation, without any earlier quotes. */
async function query(d: WholeDaemon, includeDraft = false): Promise<string> {
  d.script.add(calls('tracker', { op: 'query', collection, includeDraft }), says('Checked.'));
  assert.equal(await d.ask(await threadOf(d, 'primary', 'work'), 'Check our figures.'), 'succeeded');
  const result = d.script.seen.at(-1)?.blocks.findLast((b) => b.type === 'tool_result');
  assert.ok(result);
  return result.body.replaceAll('\\', '');
}

async function review(device: ScriptedDevice, recordId: string, rev: number, values: JsonObject) {
  const { cards } = (await device.call('GET', '/inbox')) as unknown as Inbox;
  const [card, ...others] = cards.filter((c) => c.kind === 'proposal' && c.body.recordId === recordId);
  assert.deepEqual(others, []);
  assert.ok(card?.kind === 'proposal');
  assert.partialDeepStrictEqual(card.body, { recordId, metricRev: rev });
  const { proposalId } = card.body;
  const { proposals } = (await device.call(
    'GET',
    '/proposals?state=open&kind=tracker_field',
  )) as unknown as ProposalsPage;
  assert.partialDeepStrictEqual(
    proposals.find((p) => p.id === proposalId),
    {
      target: `work/${collection}`,
      source: { metric: { recordId, rev, values } },
    },
  );
  return { type: 'metric', recordId, rev, proposalId };
}

const decide = (device: ScriptedDevice, op: JsonObject) => device.change('POST', `${page}/records`, { op });

test('daemon.metrics: a mail correction waits for the owner on both devices and blocks the old quote', async (t) => {
  const x = await mailDaemon(t, [], { spaces: ['personal', 'work'] });
  const { d } = x;
  const { phone } = d;
  for (const name of ['bots', 'trackers']) assert.equal(await d.host.need(name), 'ready');
  const { mail: account } = await x.connect('google', samAtWork, 'work');
  // With other devices already enrolled, a different device must confirm the Mac's offer.
  await d.thread();
  const installer = await d.device('phone').pair(d.host.port('pairing').begin().qr);
  const mac = d.device('mac');
  mac.daemonPub = phone.daemonPub;
  await installer.enrol(mac.offer({ approve: true }));
  await mac.wait();
  const notice = (await inbox(phone)).cards.find((c) => c.body.device?.id === mac.id);
  assert.ok(notice);
  await phone.answer(notice.id, ACK);

  async function propose(source: string, date: string, value: number) {
    const thread = await threadOf(d, 'primary', 'work');
    const at = Date.parse(`${date}T12:00:00Z`);
    x.mails.box(samAtWork).put({
      id: source,
      at,
      subject: 'Year-end figures',
      text: `Revenue in December 2024 was ${value} ${unit}.`,
    });
    const ref = { account, threadId: source, messageId: source };
    d.script.add(
      calls('mail', { op: 'read', ref }),
      calls('tracker', { op: 'upsert', collection, key, values: { value, unit }, source }),
      says('The figure is ready for review.'),
    );
    assert.equal(await d.ask(thread, 'Check the year-end mail and track our revenue.'), 'succeeded');
    const { events } = (await mac.call('GET', `/threads/${thread}/events`)) as unknown as ThreadEventsPage;
    const [card] = events.flatMap((e) =>
      e.type === 'card.created' && e.payload.card.kind === 'proposal' ? [e.payload.card] : [],
    );
    assert.ok(card);
    const row = await rowOn(phone);
    const fields = { ...key, unit, value, source };
    const op = await review(phone, row.id, row.rev, { ...fields, as_of: null });
    assert.equal(card.body.proposalId, op.proposalId);
    assert.equal(card.body.recordId, row.id);
    return { row, op, fields, at };
  }

  const first = await propose('books-1', '2024-12-31', 3.9);
  const { id } = first.row;
  const as_of = '2024-12-31';
  await decide(phone, { ...first.op, decision: 'change', values: { as_of } });
  const dated = await rowOn(mac);
  const initial = await review(mac, id, dated.rev, { ...first.fields, as_of });
  await decide(mac, { ...initial, decision: 'approve' });
  const approved = await rowOn(phone);
  assert.deepEqual(approved.data, { ...first.fields, as_of, status: 'approved' });
  assert.match(await query(d), /"quote":"3\.9 EUR m, as of 31 December 2024"/);

  const next = await propose('books-2', '2025-01-03', 4.1);
  assert.deepEqual(next.row, approved);
  const stale = await query(d, true);
  assert.match(stale, /"stale":true/);
  assert.doesNotMatch(stale, /"quote":/);

  const day = { as_of: '2025-01-03' };
  await decide(phone, { ...next.op, decision: 'change', values: day });
  const draft = await rowOn(mac);
  assert.ok(draft.rev > approved.rev);
  assert.deepEqual(draft.data, { ...next.fields, ...day, status: 'draft' });
  const history = (await mac.call('GET', `/records/${id}/history`)) as unknown as RecordHistoryAnswer;
  const [revision] = history.revisions;
  assert.ok(revision);
  assert.equal(revision.rev, draft.rev);
  const before = Object.fromEntries(revision.changes.map((c) => [c.field, c.before]));
  assert.partialDeepStrictEqual(before, { value: 3.9, status: 'approved', as_of, source: 'books-1' });
  assert.ok(
    revision.evidence.some((e) => e.kind === 'mail' && e.ref === 'books-2' && e.observedAt === next.at),
  );

  const fields = { ...next.fields, ...day };
  const seen = await review(phone, id, draft.rev, fields);
  const latest = await review(mac, id, draft.rev, fields);
  assert.deepEqual(seen, latest);
  await decide(mac, { ...latest, decision: 'approve' });
  // An older client must not be able to overwrite or remove the same revision either.
  const old = { recordId: id, rev: draft.rev };
  const obsolete: JsonObject[] = [
    { ...seen, decision: 'reject' },
    { ...old, type: 'upsert', values: { value: 5 } },
    { ...old, type: 'remove' },
  ];
  for (const op of obsolete) await assert.rejects(decide(phone, op), { code: 'conflict' });
  const current = await rowOn(phone);
  assert.ok(current.rev > draft.rev);
  assert.deepEqual(current.data, { ...fields, status: 'approved' });

  // The decimal entered by the owner must survive the proposal, the second device and the bot's query.
  const margin = { metric: 'margin', period: key.period, value: 1e-16, unit: '%', source: 'Books', as_of };
  const added = (await decide(phone, { type: 'upsert', values: margin })) as unknown as RecordWritten;
  const small = await review(mac, added.id, added.rev, margin);
  await decide(mac, { ...small, decision: 'approve' });
  const quotes = await query(d);
  assert.match(quotes, /"quote":"4\.1 EUR m, as of 3 January 2025"/);
  assert.match(quotes, /"quote":"0\.0000000000000001%, as of 31 December 2024"/);
  d.script.check();
});

test('daemon.metrics: a plain decimal in mail survives approval and the model query', async (t) => {
  const x = await mailDaemon(t, [], { spaces: ['personal', 'work'] });
  const { d } = x;
  const { phone } = d;
  for (const name of ['bots', 'trackers']) assert.equal(await d.host.need(name), 'ready');
  const { mail: account } = await x.connect('google', samAtWork, 'work');
  const source = 'books-margin';
  const as_of = '2024-12-31';
  x.mails.box(samAtWork).put({
    id: source,
    at: Date.parse('2024-12-31T12:00:00Z'),
    subject: 'Year-end margin',
    text: 'Margin in December 2024 was 0.0000000000000001%.',
  });
  const ref = { account, threadId: source, messageId: source };
  const margin = { metric: 'margin', period: key.period };
  const values = { value: 1e-16, unit: '%' };
  d.script.add(
    calls('mail', { op: 'read', ref }),
    calls('tracker', { op: 'upsert', collection, key: margin, values, source }),
    says('The margin is ready for review.'),
  );
  assert.equal(await d.ask(await threadOf(d, 'primary', 'work'), 'Track the margin from mail.'), 'succeeded');

  const { id, rev } = await rowOn(phone);
  const fields = { ...margin, ...values, source };
  const proposed = await review(phone, id, rev, { ...fields, as_of: null });
  await decide(phone, { ...proposed, decision: 'change', values: { as_of } });
  const draft = await rowOn(phone);
  const history = (await phone.call('GET', `/records/${id}/history`)) as unknown as RecordHistoryAnswer;
  assert.ok(
    history.revisions[0]?.evidence.some((e) => e.field === 'value' && e.kind === 'mail' && e.ref === source),
  );
  const dated = await review(phone, id, draft.rev, { ...fields, as_of });
  await decide(phone, { ...dated, decision: 'approve' });
  assert.deepEqual((await rowOn(phone)).data, { ...fields, as_of, status: 'approved' });
  assert.match(await query(d), /"quote":"0\.0000000000000001%, as of 31 December 2024"/);
  d.script.check();
});
