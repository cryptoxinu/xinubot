import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { openOf } from '../../src/store/index.ts';
import { purgeOwn } from '../../src/store/purge.ts';
import { DEVICE, tempStore, typed } from '../support/temp-store.ts';

test('store.compact: purged words are in no byte of the database, and a search still finds the right rows', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const say = (text: string, n: number): string =>
    s.store.tx(
      (tx) =>
        tx.acceptOwnerMessage({ deviceId: DEVICE, clientOpId: `op-${n}`, threadId, blocks: typed(text) })
          .messageId,
    );
  const ids = ['alpha apple', 'the quokkatown ferry', 'gamma grape', 'delta damson'].map(say);
  const [, purged = '', gamma] = ids;
  s.store.tx((tx) => {
    // A number that is missing, as after a rejected write.
    openOf(tx)
      .db.prepare('UPDATE messages SET n = 90 WHERE id = ?')
      .run([ids[3] ?? '']);
    purgeOwn(tx, 'messages', [purged], 'tmb_1');
    const seqs = tx.prepare("SELECT seq FROM events WHERE payload LIKE '%quokkatown%'").all();
    purgeOwn(
      tx,
      'events',
      seqs.map((e) => String(e['seq'])),
      'tmb_1',
    );
  });
  s.store.compact();
  const found = (word: string): unknown[] =>
    s.store.readTx((r) =>
      r
        .prepare(
          `SELECT m.id FROM messages_fts f JOIN messages m ON m.n = f.rowid WHERE messages_fts MATCH ? ORDER BY m.n`,
        )
        .all([word])
        .map((m) => m['id']),
    );
  assert.deepEqual([found('gamma'), found('quokkatown')], [[gamma], []]);
  for (const f of readdirSync(s.dir.root).filter((name) => name.startsWith('xinu.db')))
    assert.ok(!readFileSync(join(s.dir.root, f), 'latin1').includes('quokkatown'), f);
  assert.equal(statSync(`${s.dir.database}-wal`).size, 0);
  assert.equal(say('epsilon elder', 9).startsWith('msg_'), true);
  assert.equal(found('epsilon').length, 1);
});
