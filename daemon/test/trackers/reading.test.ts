import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putWaiting, takeWaiting } from '../../src/trackers/reading.ts';
import { tempStore } from '../support/temp-store.ts';

test('extract.gate: recovery of the same firing does not spend another try, even on the last run', (t) => {
  const x = tempStore(t);
  const s = { space: 'work', extractor: 'pipeline' };
  const at = x.clock.now();
  const mail = { kind: 'mail' as const, ref: 'acc_1/t/m', accountId: 'acc_1', at };
  x.store.tx((tx) => putWaiting(tx, s, { ...mail, handles: ['a@firm.example'] }, at));
  const take = (n: number) =>
    x.store.tx((tx) => takeWaiting(tx, s, { by: String(n), most: 20, now: at + n * 3_600_000 }));
  for (const n of [1, 2, 3]) {
    assert.deepEqual(take(n), [mail]);
    x.reopen();
    assert.deepEqual(take(n), [mail]);
  }
  assert.deepEqual(take(4), []);
  const row = x.store.readTx((r) => r.prepare('SELECT * FROM extracted_items').get());
  assert.deepEqual([row?.['tries'], row?.['state'], row?.['pending_handles']], [3, 'failed', '[]']);
});
