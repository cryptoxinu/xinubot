import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteRead, putWaiting, takeWaiting, wasRead } from '../../src/trackers/reading.ts';
import { tempStore } from '../support/temp-store.ts';

test('extract.gate: retention only expires finished items on the shelf being written', (t) => {
  const x = tempStore(t);
  const at = x.clock.now();
  const now = at + 91 * 86_400_000;
  const personal = { space: 'personal', extractor: 'booking' };
  const shelves = [
    personal,
    { ...personal, space: 'work' },
    { ...personal, extractor: 'pipeline' },
    { space: 'work', extractor: 'pipeline' },
  ];
  const open = { kind: 'mail' as const, ref: 'acc_1/t/m', accountId: 'acc_1', at };
  const done = { ...open, ref: 'acc_1/t/old' };
  x.store.tx((tx) => {
    for (const shelf of shelves) {
      putWaiting(tx, shelf, { ...open, handles: ['a@firm.example'] }, at);
      takeWaiting(tx, shelf, { by: 'interrupted', most: 1, now: at });
      noteRead(tx, shelf, done, { state: 'done', now: at });
    }
    noteRead(tx, personal, { ...open, ref: 'acc_1/t/new' }, { state: 'done', now });
  });
  x.reopen();
  for (const shelf of shelves) {
    assert.equal(
      x.store.readTx((r) => wasRead(r, shelf, done)),
      shelf !== personal,
    );
    assert.deepEqual(
      x.store.tx((tx) => takeWaiting(tx, shelf, { by: 'recovery', most: 1, now })),
      [open],
    );
  }
});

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

test('extract.gate: a superseded firing cannot reclaim an expired lease or spend the last try', (t) => {
  const x = tempStore(t);
  const s = { space: 'work', extractor: 'pipeline' };
  const at = x.clock.now();
  const mail = { kind: 'mail' as const, ref: 'acc_1/t/m', accountId: 'acc_1', at };
  x.store.tx((tx) => putWaiting(tx, s, { ...mail, handles: ['a@firm.example'] }, at));
  const take = (by: string, hour: number) =>
    x.store.tx((tx) => takeWaiting(tx, s, { by, most: 20, now: at + hour * 3_600_000 }));
  assert.deepEqual(take('A', 0), [mail]);
  assert.deepEqual(take('B', 1), [mail]);
  x.reopen();
  assert.deepEqual(take('A', 2), []);
  assert.deepEqual(take('C', 2), [mail]);
  assert.deepEqual(take('B', 3), []);
  assert.deepEqual(take('C', 3), [mail]);
  assert.deepEqual(take('D', 4), []);
});
