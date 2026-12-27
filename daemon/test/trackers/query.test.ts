import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { query } from '../../src/trackers/query.ts';
import { conditionsOf, viewsOf } from '../../src/trackers/schema.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import { type TrackerLab, byHand, eur, shippedTracker, trackerLab } from './support/lab.ts';

const firms = (value: JsonObject): unknown[] =>
  (value['records'] as { data: JsonObject }[]).map((r) => r.data['firm']);

test('query: conditions and orders go by the type of a field, and an empty one stands last', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  for (const [firm, stage, amount, due] of [
    ['Aspen', 'lead', eur(900), '2027-02-01'],
    ['Birch', 'meeting', eur(10_000), null],
    ['Cedar', 'lead', null, '2026-12-01'],
    ['dogwood', null, { minor: 700, currency: 'USD' }, '2027-01-01'],
  ] as const)
    await x.edit(byHand({ firm, stage, amount, next_step_due: due }));
  const thread = x.chat();
  await x.tell(thread, 'Hello.');
  const ask = async (more: JsonObject): Promise<unknown[]> =>
    firms((await x.use(thread, 'query', { collection: 'pipeline', ...more })).value);
  const where = (field: string, op: string, value?: unknown): JsonObject => ({
    where: [{ field, op, ...(value === undefined ? {} : { value }) }] as never,
  });
  assert.deepEqual(await ask(where('firm', 'eq', 'DOGWOOD')), ['dogwood']);
  assert.deepEqual(await ask(where('firm', 'contains', 'c')), ['Birch', 'Cedar']);
  assert.deepEqual(await ask(where('stage', 'in', ['lead', 'passed'])), ['Aspen', 'Cedar']);
  assert.deepEqual(await ask(where('stage', 'ne', 'lead')), ['Birch', 'dogwood']);
  assert.deepEqual(await ask(where('stage', 'empty')), ['dogwood']);
  // Nine euros are less than a hundred, and nothing is said of dollars.
  assert.deepEqual(await ask(where('amount', 'gt', eur(1_000))), ['Birch']);
  assert.deepEqual(await ask(where('next_step_due', 'lte', '2027-01-01')), ['Cedar', 'dogwood']);
  assert.deepEqual(await ask({ sort: [{ field: 'next_step_due', dir: 'desc' }] }), [
    ...['Aspen', 'dogwood', 'Cedar', 'Birch'],
  ]);
  assert.deepEqual(await ask({ sort: [{ field: 'firm', dir: 'asc' }], limit: 2 }), ['Aspen', 'Birch']);
  const page = (await x.use(thread, 'query', { collection: 'pipeline', limit: 3, fields: ['firm'] })).value;
  assert.deepEqual(
    [page['total'], (page.records ?? []).map((r) => Object.keys(r.data))],
    [4, [['firm'], ['firm'], ['firm']]],
  );
  assert.deepEqual(await ask({ limit: 3, after: page['next'] ?? '' }), ['dogwood']);
  assert.equal(
    await x.refused(thread, 'query', { collection: 'pipeline', ...where('colour', 'eq', 'red') }),
    'invalid_argument: where',
  );
  assert.equal(
    await x.refused(thread, 'query', { collection: 'pipeline', ...where('next_step_due', 'lt', 'soon') }),
    'invalid_argument: next_step_due',
  );
});

/** Rows as they are kept, put there without the way that each of them takes. */
function plant(x: TrackerLab, rows: number): void {
  x.tx((tx) => {
    const put = tx.prepare(
      `INSERT INTO records (id, space, collection, data, rev, origin, labels, updated_at, created_at)
       VALUES (?, 'work', 'pipeline', ?, 1, 'owner', '{}', 0, 0)`,
    );
    for (let i = 0; i < rows; i++)
      put.run([
        `rec_${String(i).padStart(26, '0')}`,
        JSON.stringify({
          ...{ firm: `Firm ${(i * 7919) % rows}`, contact: `Contact ${i}`, stage: 'lead' },
          ...{ amount: eur((i * 7919) % 100_000), next_step: 'Send them the deck and ask for a day' },
          next_step_due: `2027-0${1 + (i % 9)}-1${i % 10}`,
        }),
      ]);
  });
}
test('query: a page of 10,000 rows, with a condition and an order, is there in under 100 ms', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  plant(x, 10_000);
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    const began = performance.now();
    const found = x.store.readTx((r) => {
      const c = findCollection(r, 'work', 'pipeline') ?? assert.fail();
      return query(r, c, {
        where: [{ field: 'next_step_due', op: 'lt', value: '2027-06-01' }],
        sort: [
          { field: 'amount', dir: 'desc' },
          { field: 'firm', dir: 'asc' },
        ],
        limit: 25,
      });
    });
    times.push(performance.now() - began);
    assert.deepEqual([found.rows.length, found.total], [25, 5_556]);
  }
  // The fastest of seven: a machine that does something else only ever adds time.
  const fastest = Math.min(...times);
  t.diagnostic(`query over 10,000 rows: ${times.map((ms) => ms.toFixed(0)).join(', ')} ms`);
  assert.ok(fastest < 100, `${fastest.toFixed(0)} ms`);
});

test('query.view_now: a view holds a time against the moment of the look, and what has no time is not over', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', 'trips'));
  const now = x.clock.now();
  const at = (hours: number) => ({
    local: new Date(now + hours * 3_600_000).toISOString().slice(0, 16),
    timeZone: 'UTC',
  });
  const add = (provider: string, values: JsonObject) =>
    x.edit({ type: 'upsert', values: { provider, trip: 'One', kind: 'car', ...values } }, 'work/trips');
  await add('Later', { start: at(30), end: at(50) });
  await add('Now', { start: at(-2), end: at(2) });
  await add('Over', { start: at(-9), end: at(-1) });
  await add('Open', { start: at(40) });
  await add('Off', { start: at(1), end: at(5), status: 'cancelled' });
  const shows = async (view: string): Promise<unknown[]> => {
    const page = await x.route(
      'GET /trackers/{space}/{slug}',
      { space: 'work', slug: 'trips' },
      {},
      { query: { view } },
    );
    return (page['rows'] as { data: JsonObject }[]).map((r) => r.data['provider']);
  };
  assert.deepEqual(await shows('upcoming'), ['Now', 'Later', 'Open']);
  assert.deepEqual(await shows('past'), ['Over']);
  await x.wait(3 * 3_600_000);
  assert.deepEqual(await shows('past'), ['Now', 'Over']);
  const fields = [{ name: 'at', type: 'datetime' as const }];
  const view = (op: string, value: string) => [{ name: 'v', where: [{ field: 'at', op, value }] }];
  assert.throws(() => viewsOf(view('eq', 'now'), fields), /order/);
  assert.throws(() => viewsOf(view('lt', 'soon'), fields));
  assert.throws(() => conditionsOf([{ field: 'at', op: 'lt', value: 'now' }], fields));
});
