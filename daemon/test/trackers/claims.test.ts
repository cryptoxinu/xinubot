import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Claim } from '../../src/voices/claims.ts';
import { type Values, textOf } from '../../src/trackers/types.ts';
import { type TrackerLab, trackerLab } from './support/lab.ts';

const METRICS = 'work/company-metrics';
type Row = [metric: string, period: string, value: number, unit: string, asOf: string | null];
/** The owner writes a figure by hand, and approves it when it has its day. */
async function figure(x: TrackerLab, [metric, period, value, unit, asOf]: Row): Promise<string> {
  const values: Values = {
    ...{ metric, period, value, unit },
    ...(asOf === null ? { status: 'draft' } : { status: 'approved', as_of: asOf }),
  };
  const { id } = await x.edit({ type: 'upsert', values }, METRICS);
  return textOf(id);
}
/** A first row by a bot makes the tracker. */
async function lab(
  t: Parameters<typeof trackerLab>[0],
  ...rows: Row[]
): Promise<TrackerLab & { talk: string }> {
  const x = await trackerLab(t);
  const thread = x.chat();
  await x.tell(thread, 'Our churn was 9 % in 2019. Our revenue in December 2026 is 4.4 EUR m so far.');
  const key = { metric: 'churn', period: '2019' };
  await x.use(thread, 'upsert', { collection: 'company-metrics', key, values: { value: 9, unit: '%' } });
  for (const row of rows) await figure(x, row);
  return Object.assign(x, { talk: thread });
}
const open = (x: TrackerLab, text: string, claims: Claim[] = []): string[] =>
  x
    .port('metricClaims')
    .check('work', text, claims)
    .open.map((o) => `${o.why}: ${o.text}`);

test('metrics.approved: a bot gets the approved figures with the words to quote, and only the owner approves one', async (t) => {
  const x = await lab(t, ['revenue', 'November 2026', 3.9, 'EUR m', '2026-11-30']);
  const { talk: thread } = x;
  const add = { collection: 'company-metrics', key: { metric: 'revenue', period: 'December 2026' } };
  await x.use(thread, 'upsert', { ...add, values: { value: 4.4, unit: 'EUR m' } });
  for (const values of [{ status: 'approved' }, { as_of: '2026-12-31' }])
    assert.equal(await x.refused(thread, 'upsert', { ...add, values }), 'policy_blocked: owner_only');

  const { value } = await x.use(thread, 'query', { collection: 'company-metrics' });
  assert.deepEqual(
    value.records?.map((r) => [r.data['period'], r['quote']]),
    [['November 2026', '3.9 EUR m, as of 30 November 2026']],
  );
  assert.equal(value['draftsLeftOut'], 2);
  const all = await x.use(thread, 'query', { collection: 'company-metrics', includeDraft: true });
  const drafts = all.value.records?.filter((r) => r['draft'] === true) ?? [];
  assert.deepEqual([drafts.length, drafts.some((r) => 'quote' in r)], [2, false]);

  const port = x.port('metricClaims');
  const [claim, ...more] = port.approved('work', ['Revenue']);
  assert.deepEqual([claim?.value, claim?.unit, claim?.asOf, more], [3.9, 'EUR m', '2026-11-30', []]);
  assert.deepEqual([port.approved('personal'), port.approved('work', ['churn'])], [[], []]);
});

test('metrics.quote: the approved decimal survives a query even beyond fifteen fractional places', async (t) => {
  const x = await lab(
    t,
    ['margin', '2025', 1e-16, '%', '2025-12-31'],
    ['revenue', '2025', 1.0000000000000002, 'EUR m', '2025-12-31'],
    ['balance', '2025', -1234.5, 'EUR', '2025-12-31'],
  );
  const { value } = await x.use(x.talk, 'query', { collection: 'company-metrics' });
  const quotes = Object.fromEntries(
    value.records?.map((r) => [textOf(r.data['metric']), r['quote']] as const) ?? [],
  );
  assert.deepEqual(quotes, {
    margin: '0.0000000000000001%, as of 31 December 2025',
    revenue: '1.0000000000000002 EUR m, as of 31 December 2025',
    balance: '-1,234.5 EUR, as of 31 December 2025',
  });
});

test('metrics.claims: a figure in digits or in words is held against the approved value, its unit and its time', async (t) => {
  const x = await lab(
    t,
    ['revenue', 'November 2026', 3.9, 'EUR m', '2026-11-30'],
    ['revenue', 'October 2026', 3.5, 'EUR m', '2026-10-31'],
    ['recurring revenue', 'Q3 2026', 41, 'EUR m', '2026-09-30'],
    ['customers', 'November 2026', 1200, 'customers', '2026-11-30'],
    ['margin', '2025', 62.5, '%', '2025-12-31'],
    ['revenue', 'December 2026', 4.4, 'EUR m', null],
  );
  const right = [
    'Our revenue was €3.9m as of 30 November 2026, and we are on plan.',
    'Our revenue is 3.9 EUR m, as of 30 November 2026.',
    'In November we made revenue of three point nine million euros.',
    'In November we made revenue of 3,900,000 euros.',
    'Der Umsatz ist gut. Our revenue in Nov. 2026 was 3.9 million EUR.',
    'Revenue was €3.9m in November, up from €3.5m in October.',
    'We had revenue of €3.9m and recurring revenue of €41m as of 30 September.',
    'It was €3.9m in revenue and €41m in recurring revenue.',
    'We count 1,200 customers now, and the team is happy with that.',
    'Our customers grew to 1,200 by the end of November 2026.',
    'The margin was 62.5% in 2025, as you will remember.',
    'The margin was 62.5 per cent in 2025, as you will remember.',
    'Revenue was strong this time. We came to €3.9m as of 30 November.',
    // Nothing of these is a figure of the company.
    'Can we talk at 10:30 on 12 January about the revenue? One of the partners is on the 3rd floor in B2.',
    'I will call you in two weeks. We have three questions.',
  ];
  for (const text of right) assert.deepEqual(open(x, text), [], text);

  const wrong: [string, RegExp][] = [
    ['Our revenue was €4.1m as of 30 November 2026, and we are on plan.', /^differs: revenue €4\.1m$/],
    ['In November we made revenue of four point one million euros.', /^differs: revenue four point one/],
    // The unit, its size, and a currency that nobody names.
    ['Our revenue in November was $3.9m, and we are on plan.', /^differs/],
    ['Our revenue in November was €3.9bn, and we are on plan.', /^differs/],
    ['Our revenue in November was 3.9 million, and we are on plan.', /^differs/],
    ['Our revenue in November was €3.9, and we are on plan.', /^differs/],
    ['The margin was 62.5 in 2025, as you will remember.', /^differs/],
    // The time: another one, one that nobody can tell, and an old figure as if it were new.
    ['Our revenue in October was €3.9m, and we are on plan.', /^differs/],
    ['Our revenue in November 2025 was €3.9m, as you will remember.', /^differs/],
    ['Our revenue in Q4 was €3.9m, and we are on plan.', /^differs/],
    ['Our revenue last month was €3.9m, and we are on plan.', /^differs/],
    ['Our revenue is €3.5m, and we are on plan with that.', /^differs/],
    // The figure of one metric under the name of another.
    ['We had revenue of €41m and recurring revenue of €3.9m.', /^differs/],
    // A draft is no approval, and an unknown figure has none.
    ['Our revenue in December was €4.4m, and we are on plan.', /^differs/],
    ['Our churn is 2%, and that is as low as it was.', /^no_row: churn 2%$/],
    ['We want to raise €5m from you and your partners.', /^no_row: €5m$/],
    ['Our customers grew to 1,300 by the end of November.', /^differs: customers 1,300$/],
  ];
  for (const [text, why] of wrong) {
    const found = open(x, text);
    assert.ok(found.length > 0 && found.some((o) => why.test(o)), `${text} gave ${JSON.stringify(found)}`);
  }
  // Every quote that code writes passes its own check.
  const { value } = await x.use(x.talk, 'query', { collection: 'company-metrics' });
  for (const r of value.records ?? []) {
    const text = `Here is what you asked for: our ${textOf(r.data['metric'])} is ${textOf(r['quote'])}.`;
    const isOld = r.data['period'] === 'October 2026';
    assert.deepEqual(open(x, text), [], `${text} ${isOld}`);
  }
});

test('metrics.closed: a figure that was changed, taken back, removed or cannot be read is open', async (t) => {
  const x = await lab(t, ['revenue', 'November 2026', 3.9, 'EUR m', '2026-11-30']);
  const text = 'Our revenue was €3.9m as of 30 November 2026, and we are on plan.';
  const port = x.port('metricClaims');
  const claims = port.approved('work');
  const [{ recordId } = assert.fail()] = claims;
  assert.deepEqual([port.check('work', text, claims).stated, open(x, text, claims)], [claims, []]);
  const sets = (values: Values): Promise<JsonObject> =>
    x.edit({ type: 'upsert', recordId, rev: x.row(recordId).rev, values }, METRICS);

  // The same value from another source is not the row that was approved then.
  await sets({ source: 'the new books' });
  assert.deepEqual([open(x, text, claims), open(x, text)], [['changed: revenue 3.9 EUR m'], []]);
  await sets({ value: 4.1 });
  assert.deepEqual(open(x, text, claims), ['changed: revenue €3.9m']);
  await sets({ value: 3.9 });
  await sets({ status: 'draft' });
  assert.deepEqual([port.approved('work'), open(x, text)], [[], ['no_row: revenue €3.9m']]);
  await sets({ status: 'approved' });
  await sets({ as_of: null });
  assert.deepEqual(port.approved('work'), [], 'without its day it cannot be told');
  await sets({ as_of: '2026-11-30' });
  assert.equal(port.approved('work').length, 1);
  await x.edit({ type: 'remove', recordId, rev: x.row(recordId).rev }, METRICS);
  assert.deepEqual([port.approved('work'), open(x, text, claims).length], [[], 1]);

  // Where the owner has taken away that only they approve, nothing is approved.
  await figure(x, ['revenue', 'November 2026', 3.9, 'EUR m', '2026-11-30']);
  assert.deepEqual(open(x, text), []);
  const file = x.file('spaces/work/trackers/company-metrics.yaml');
  assert.match(file, /owner_only/);
  x.put({
    'spaces/work/trackers/company-metrics.yaml': file.replace(/owner_only:[^\n]*(?:\n[ -]+[^\n]*)*/, ''),
  });
  await x.wait(1);
  assert.deepEqual([port.approved('work'), open(x, text).length], [[], 1]);

  // And a store that does not answer approves nothing.
  const readTx = x.store.readTx.bind(x.store);
  x.store.readTx = () => {
    throw new Error('the disk is gone');
  };
  try {
    assert.deepEqual([port.approved('work'), open(x, text)], [[], ['no_row: €3.9m']]);
  } finally {
    x.store.readTx = readTx;
  }
});
