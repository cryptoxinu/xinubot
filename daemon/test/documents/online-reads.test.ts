import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OnlineReads } from '../../src/documents/online/reads.ts';
import { COUNTED } from '../../src/engine/nights.ts';
import { letGoOfInvitations } from '../../src/memory/purge/accounts.ts';
import type { Store } from '../../src/store/index.ts';
import { lab } from './support/orders.ts';

const DAY = 24 * 60 * 60_000;

test('online.reads: what a conversation has read is known for thirty days, and goes with the account', async (t) => {
  const x = await lab(t);
  const tag = await x.tag(x.w, x.source);
  const store: Pick<Store, 'tx' | 'readTx'> = { tx: (fn) => x.p.tx(fn), readTx: (fn) => x.p.read(fn) };
  let ahead = 0;
  const clock = { now: () => x.p.clock.now() + ahead };
  const reads = new OnlineReads({ clock, store: () => store as Store });
  const { threadId } = x.w.ctx.run;
  const account = String(x.source['account']);
  const place = { account, fileId: String(x.source['fileId']) };
  const nights = (): void =>
    x.p.tx((tx) =>
      tx
        .prepare('INSERT OR REPLACE INTO meta (key, value, created_at) VALUES (?, ?, 0)')
        .run([COUNTED, String(clock.now())]),
    );
  assert.deepEqual(reads.of(threadId, place), [tag]);
  assert.deepEqual(reads.of(threadId, { ...place, fileId: 'another' }), []);

  // A clock that jumps ahead makes nothing old.
  nights();
  ahead = 31 * DAY;
  reads.tidy();
  assert.deepEqual(reads.of(threadId, place), [tag]);
  // It was read once more, so it counts from there.
  ahead = 20 * DAY;
  reads.note(threadId, place, tag);
  reads.note('thr_that_is_gone', place, tag);
  ahead = 31 * DAY;
  nights();
  reads.tidy();
  assert.deepEqual([reads.of(threadId, place), reads.of('thr_that_is_gone', place)], [[tag], []]);
  ahead = 51 * DAY;
  nights();
  reads.tidy();
  assert.deepEqual(reads.of(threadId, place), []);

  for (const of of [account, 'acc_of_another']) reads.note(threadId, { ...place, account: of }, tag);
  x.p.tx((tx) => letGoOfInvitations(tx, [account]));
  assert.deepEqual(reads.of(threadId, place), []);
  assert.deepEqual(reads.of(threadId, { ...place, account: 'acc_of_another' }), [tag]);
});
