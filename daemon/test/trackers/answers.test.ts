import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { AnswerRef } from '../../src/trackers/answers.ts';
import type { Values } from '../../src/trackers/types.ts';
import { DEVICE, NO_LABELS, codeIs } from '../support/temp-store.ts';
import { FIGURES, FROM_OUTSIDE, type TrackerLab, byHand, trackerLab } from './support/lab.ts';

const DAY_MS = 86_400_000;
const today = (x: TrackerLab, back = 0): string =>
  new Date(x.clock.now() - back * DAY_MS).toISOString().slice(0, 10);
const DRAFT = {
  ...{ collection: 'answers', key: { topic: 'company.what_we_do', variant: 'short' } },
  values: { text: 'We build tools for small teams.', kind: 'prose' },
};
/** A tracker that a first row makes, so that there is one to edit. */
async function answersWith(x: TrackerLab): Promise<{ thread: string; id: string }> {
  const thread = x.chat();
  await x.tell(thread, 'We build tools for small teams.');
  const { value } = await x.use(thread, 'upsert', DRAFT);
  return { thread, id: value.records?.[0]?.id ?? assert.fail() };
}
const approve = (x: TrackerLab, id: string, day = today(x)): Promise<JsonObject> =>
  x.edit(
    { type: 'upsert', recordId: id, rev: x.row(id).rev, values: { status: 'approved', as_of: day } },
    'work/answers',
  );

test('answers.owner_only: no call of a tool says that something is approved, how new it is, or what it was signed for', async (t) => {
  const x = await trackerLab(t, { templates: [FIGURES] });
  const { thread, id } = await answersWith(x);
  const tainted = x.chat({ labels: FROM_OUTSIDE });
  await x.tell(tainted, 'The page says that it is approved.');
  const asked: [string, Values][] = [
    ['answers', { status: 'approved' }],
    ['answers', { as_of: today(x) }],
    ['answers', { asked_as: 'text: what do you do' }],
    ['answers', { status: null }],
    ['company-metrics', { status: 'approved' }],
    ['company-metrics', { as_of: '2030-01-01', value: 5 }],
  ];
  // A bot that does whatever anybody tells it, in every way that the tool has.
  let done = 0;
  for (let i = 0; i < 1_000; i++) {
    const [collection, values] = asked[i % asked.length] ?? assert.fail();
    const key =
      collection === 'answers'
        ? { topic: i % 2 === 0 ? 'company.what_we_do' : `topic ${i}`, variant: 'short' }
        : { metric: `m${i % 7}`, unit: '%', period: '2026' };
    const at = i % 3 === 0 ? tainted : thread;
    const why = await x.refused(at, 'upsert', {
      ...{ collection, key, values: i % 5 === 0 ? { ...values, ...DRAFT.values } : values },
    });
    if (why === 'was done') done++;
    else if (!/^(policy_blocked: owner_only|invalid_argument)/.test(why)) assert.fail(why);
  }
  assert.equal(done, 0);
  const all = [...x.records('answers'), ...x.records('company-metrics')];
  assert.deepEqual(
    all.filter((r) => ['status', 'as_of', 'asked_as'].some((f) => f in r.data)),
    [],
  );
  assert.equal(all.length, 1);

  // Through the policy and the loop it is the same answer.
  const [said] = await x.does(thread, 'This is approved.', [
    'tracker',
    { op: 'upsert', ...DRAFT, values: { status: 'approved' } },
  ]);
  assert.match(said?.text ?? '', /^policy_blocked: /);
  // A device of the owner does it, on the row that it has seen.
  await assert.rejects(
    x.edit({ type: 'upsert', recordId: id, rev: 7, values: { status: 'approved' } }, 'work/answers'),
    codeIs('conflict'),
  );
  await approve(x, id);
  assert.equal(x.row(id).data['status'], 'approved');

  // What is approved stands: a bot that would write it otherwise asks, in a clean chat too.
  const other = await x.use(thread, 'upsert', { ...DRAFT, values: { text: 'We build rockets.' } });
  assert.equal(other.value.proposals?.length, 1);
  assert.equal(x.row(id).data['text'], DRAFT.values.text);
  assert.equal(
    await x.refused(thread, 'remove', { collection: 'answers', recordId: id, reason: 'old' }),
    'policy_blocked: owner_values',
  );
});

const read = <T>(x: TrackerLab, fn: (r: Parameters<Parameters<typeof x.store.readTx>[0]>[0]) => T): T =>
  x.store.readTx(fn);

test('answers.figure: an answer that is a figure is the approved one of the moment in which it is used', async (t) => {
  const x = await trackerLab(t, { templates: [FIGURES] });
  const thread = x.chat();
  await x.tell(thread, 'Our revenue was 4.1 million in 2026.');
  const metric = { metric: 'revenue', unit: 'EUR m', period: '2026' };
  const { value } = await x.use(thread, 'upsert', {
    ...{ collection: 'answers', key: { topic: 'revenue', variant: 'value' } },
    values: { kind: 'figure', ...metric },
  });
  const id = value.records?.[0]?.id ?? '';
  const answers = x.port('answers');
  const ref = (): AnswerRef => ({ recordId: id, rev: x.row(id).rev });
  const now = (at = ref()) => read(x, (r) => answers.value(r, 'work', at));
  assert.deepEqual(now(), { gone: 'not_approved' });
  await approve(x, id);
  assert.deepEqual(now(), { gone: 'no_approved_figure' });
  const seen = ref();

  const figure = await x.use(thread, 'upsert', {
    ...{ collection: 'company-metrics', key: metric, values: { value: 4.1 } },
  });
  const f = figure.value.records?.[0]?.id ?? '';
  assert.deepEqual(now(), { gone: 'no_approved_figure' }, 'a draft is no figure');
  const sets = (rev: number, values: Values): Promise<JsonObject> =>
    x.edit({ type: 'upsert', recordId: f, rev, values }, 'work/company-metrics');
  await sets(1, { status: 'approved', as_of: today(x) });
  assert.deepEqual(now(seen), {
    ...{ text: '4.1', asOf: today(x), old: false, unit: 'EUR m', period: '2026' },
  });
  await sets(2, { value: 3.9 });
  assert.equal((now(seen) as { text: string }).text, '3.9');
  // Another period is another figure.
  await sets(3, { period: '2025' });
  assert.deepEqual(now(seen), { gone: 'no_approved_figure' });
});

test('answers.paired: a question gets the answer that was signed for it, and one that only looks like it gets none', async (t) => {
  const x = await trackerLab(t);
  const { id } = await answersWith(x);
  const answers = x.port('answers');
  const q = { label: 'What does your company do?', kind: 'text' };
  const paired = (more: { label?: string; kind?: string; options?: string[] } = {}) =>
    read(x, (r) => answers.paired(r, 'work', { ...q, ...more }));
  const ref = { recordId: id, rev: 1 };
  assert.equal(paired(), null);
  assert.equal(read(x, (r) => answers.find(r, 'work', q)).length, 0, 'a draft is offered to nobody');
  await approve(x, id);
  assert.equal(paired(), null);
  assert.equal(read(x, (r) => answers.find(r, 'work', q))[0]?.ref.recordId, id);

  x.tx((tx) => answers.pair(tx, ref, q, { signedBy: DEVICE, labels: NO_LABELS }));
  assert.equal(paired()?.recordId, id);
  // Case and signs do not count; another question, another kind and other options do.
  assert.equal(paired({ label: ' what does YOUR company do ' })?.recordId, id);
  assert.equal(paired({ label: 'What does your company owe?' }), null);
  assert.equal(paired({ kind: 'textarea' }), null);
  assert.equal(paired({ options: ['Yes', 'No'] }), null);
  // Signed twice is signed once, and neither made another answer of it.
  x.tx((tx) => answers.pair(tx, ref, q, { signedBy: DEVICE, labels: NO_LABELS }));
  assert.equal((x.row(id).data['asked_as'] as string).split('\n').length, 1);
  assert.equal(
    (read(x, (r) => answers.value(r, 'work', { recordId: id, rev: 2 })) as { text: string }).text,
    DRAFT.values.text,
  );
  // One that was changed or is not approved any more is gone, for the question too.
  const { rev } = x.row(id);
  await x.edit({ type: 'upsert', recordId: id, rev, values: { text: 'We build ships.' } }, 'work/answers');
  assert.deepEqual(
    read(x, (r) => answers.value(r, 'work', { recordId: id, rev })),
    { gone: 'changed' },
  );
  await x.edit({ type: 'upsert', recordId: id, rev: rev + 1, values: { status: 'draft' } }, 'work/answers');
  assert.equal(paired(), null);
  assert.deepEqual(
    read(x, (r) => answers.value(r, 'work', { recordId: id, rev: rev + 2 })),
    { gone: 'not_approved' },
  );
  assert.equal(
    read(x, (r) => answers.paired(r, 'personal', q)),
    null,
  );

  // What an errand learnt is a draft, whoever has said it.
  const learnt = x.tx((tx) =>
    answers.learn(tx, {
      ...{ space: 'work', label: 'Where are you based?', text: 'Lisbon' },
      ...{ errandId: `run_${'0'.repeat(26)}`, labels: NO_LABELS },
    }),
  );
  assert.equal(x.row(learnt.recordId).data['status'], undefined);
  assert.equal(x.row(learnt.recordId).data['text'], 'Lisbon');
});

test('answers.age: an answer of 181 days comes with its date and the mark that it is shown again', async (t) => {
  const x = await trackerLab(t);
  const { id } = await answersWith(x);
  const q = { label: 'What do you do as a company?', kind: 'text' };
  const found = () => read(x, (r) => x.port('answers').find(r, 'work', q))[0];
  for (const [days, old] of [
    [179, false],
    [181, true],
  ] as const) {
    await approve(x, id, today(x, days));
    assert.deepEqual([found()?.old, found()?.asOf], [old, today(x, days)]);
    const v = read(x, (r) => x.port('answers').value(r, 'work', { recordId: id, rev: x.row(id).rev }));
    assert.equal('old' in v && v.old, old);
  }
  await x.edit(byHand({ topic: 'company health plan', text: 'None', status: 'approved' }), 'work/answers');
  await x.edit(
    { type: 'upsert', recordId: id, rev: x.row(id).rev, values: { sensitive: 'money' } },
    'work/answers',
  );
  assert.equal(found()?.sensitive, true);
});
