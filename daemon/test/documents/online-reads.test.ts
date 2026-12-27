import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OnlineReads } from '../../src/documents/online/reads.ts';
import { COUNTED } from '../../src/engine/nights.ts';
import { letGoOfInvitations } from '../../src/memory/purge/accounts.ts';
import type { Store } from '../../src/store/index.ts';
import { says } from '../support/loop-lab.ts';
import { memoryStart } from '../support/memory-start.ts';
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
  const place = { account: x.source['account'] as string, fileId: x.source['fileId'] as string };
  const theirs = { ...place, account: 'acc_of_another' };
  const nights = (): void => {
    x.p.tx((tx) => {
      tx.prepare('INSERT OR REPLACE INTO meta (key, value, created_at) VALUES (?, ?, 0)').run([
        COUNTED,
        String(clock.now()),
      ]);
    });
  };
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
  assert.deepEqual(reads.of(threadId, place), [], 'also before anybody has tidied up');
  reads.tidy();
  assert.equal(x.p.read((r) => r.prepare('SELECT count(*) AS n FROM online_reads').get())?.['n'], 0);

  for (const at of [place, theirs]) reads.note(threadId, at, tag);
  x.p.tx((tx) => letGoOfInvitations(tx, [place.account]));
  assert.deepEqual(reads.of(threadId, place), []);
  assert.deepEqual(reads.of(threadId, theirs), [tag]);
});

test('online.reads: with a message that is purged goes what its conversation has read, and no other', async (t) => {
  const x = await memoryStart(t);
  const [mine, theirs] = [x.chat(), x.chat()];
  await x.tell(mine, 'Look at the sheet of the bakery.', says('I have.'));
  await x.tell(theirs, 'Look at the sheet of the garden.', says('I have.'));
  const store: Pick<Store, 'tx' | 'readTx'> = { tx: (fn) => x.tx(fn), readTx: (fn) => x.store.readTx(fn) };
  const reads = new OnlineReads({ clock: x.clock, store: () => store as Store });
  const place = { account: 'acc_of_sheets', fileId: 'prices' };
  for (const thread of [mine, theirs]) reads.note(thread, place, 'a-tag');
  const message = x.store.readTx((r) =>
    r.prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner'").get([mine]),
  );
  const p = x.port('purger');
  const g = await p.gather([String(message?.['id'])]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  assert.equal(x.count('SELECT count(*) FROM threads WHERE id = ?', mine), 1, 'the conversation stays');
  assert.deepEqual([reads.of(mine, place), reads.of(theirs, place)], [[], ['a-tag']]);
});
