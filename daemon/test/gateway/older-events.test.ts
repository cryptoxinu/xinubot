import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { eventsBefore } from '../../src/gateway/routes/read.ts';
import { paired } from '../support/paired.ts';
import { DEVICE, tempStore, typed } from '../support/temp-store.ts';

test('sync.older_events: a page of older events sorts nothing, however long the talk is', (t) => {
  const s = tempStore(t);
  const [thread, other] = [s.thread(), s.thread()];
  s.store.tx((tx) => {
    for (let n = 0; n < 20; n++) {
      const threadId = n % 2 === 0 ? thread : other;
      tx.acceptOwnerMessage({
        deviceId: DEVICE,
        clientOpId: `op-${n}`,
        threadId,
        blocks: typed(`Line ${n}`),
      });
    }
  });
  s.store.readTx((r) => {
    const last = Number(
      r.prepare('SELECT max(seq) AS n FROM events WHERE thread_id = ?').get([thread])?.['n'],
    );
    for (const before of [undefined, last]) {
      const { sql, values } = eventsBefore(r, thread, before);
      const plan = r.prepare(`EXPLAIN QUERY PLAN SELECT * FROM events ${sql}`).all([...values, 5]);
      const steps = plan.map((x) => String(x['detail']));
      assert.ok(steps.length > 0);
      assert.ok(!steps.some((x) => x.includes('TEMP B-TREE') || x.startsWith('SCAN')), steps.join('; '));
    }
  });
});

test('sync.older_pages: each page is what stood before that number, with other talks in between', async (t) => {
  const { g, phone } = await paired(t);
  const [thread, other] = [g.thread(), g.thread()];
  for (let n = 0; n < 9; n++) {
    await phone.change('POST', `/threads/${n % 3 === 2 ? other : thread}/messages`, {
      blocks: typed(`Line ${n}`) as unknown as JsonObject[],
    });
  }
  const seqs = (id: string): number[] =>
    g.host.store.readTx((r) =>
      r
        .prepare('SELECT seq FROM events WHERE thread_id = ? ORDER BY seq')
        .all([id])
        .map((x) => Number(x['seq'])),
    );
  const [mine, theirs] = [seqs(thread), seqs(other)];
  assert.ok(mine.length > 6 && theirs.length > 2);
  assert.ok(
    theirs.some((n) => n > (mine[0] ?? 0) && n < (mine.at(-1) ?? 0)),
    'they lie between',
  );
  const head = g.host.store.head().seq;
  // Its own numbers, those of another talk, and some that are no event at all.
  for (const before of [undefined, ...mine, ...theirs, 1, head + 50]) {
    const asked = before === undefined ? '' : `&before=${before}`;
    const page = await phone.call('GET', `/threads/${thread}/events?limit=4${asked}`);
    const all = mine.filter((n) => before === undefined || n < before);
    assert.deepEqual(
      (page['events'] as { seq: number }[]).map((e) => e.seq),
      all.slice(-4),
      `before ${before}`,
    );
    assert.equal(page['more'], all.length > 4, `before ${before}`);
  }
});
