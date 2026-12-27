import assert from 'node:assert/strict';
import { test } from 'node:test';
import { query } from '../../src/trackers/query.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import { type TrackerLab, eur, trackerLab } from './support/lab.ts';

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
