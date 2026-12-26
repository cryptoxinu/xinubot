import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CARD, DEVICE, codeIs } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const ACCOUNT = 'acc_01JZ0000000000000000000001';

test('attempt.paused: a daemon that begins while everything is paused closes what the last one had under way', async (t) => {
  const d = await wholeDaemon(t, []);
  // It has closed what it found itself, so the rows below are left for the next one.
  assert.equal(await d.host.need('credentials'), 'ready');
  const thread = await d.thread();
  d.store.tx((x) => {
    x.prepare(
      `INSERT INTO cards (id, thread_id, run_id, kind, state, body, created_by, labels, created_at)
       VALUES (?, ?, 'run_01JZ0000000000000000000001', 'sign_in', 'open', ?, 'engine', ?, 1)`,
    ).run([
      ...[CARD, thread, JSON.stringify({ accountId: ACCOUNT, reason: 'expired' })],
      JSON.stringify({ spaces: [], private: false, untrusted: false, privateSources: [] }),
    ]);
    x.prepare(
      `INSERT INTO sign_ins (id, account_id, card_id, device_id, run_id, lease_id, document, binding, generation, stages,
         codes, is_to_keep, phase, ends_at, created_at)
       VALUES ('one', ?, ?, ?, 'run_01JZ0000000000000000000001', 'l', 'd', 1, 3, '[]', 0, 0, 'sent', 9, 1)`,
    ).run([ACCOUNT, CARD, DEVICE]);
  });
  await d.stop();
  const db = new DatabaseSync(join(d.root, 'xinu.db'));
  try {
    db.exec("UPDATE meta SET value = '1' WHERE key = 'paused'");
  } finally {
    db.close();
  }
  const next = await wholeDaemon(t, [], {
    again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets), mac: d.mac },
  });
  assert.equal(await next.host.need('credentials'), 'ready');
  await assert.rejects(async () => next.host.need('browser'), codeIs('paused'));
  const rows = (sql: string): unknown[] => next.rows(sql).map((r) => ({ ...r }));
  assert.deepEqual(rows('SELECT phase, outcome FROM sign_ins'), [{ phase: 'over', outcome: 'unconfirmed' }]);
  assert.deepEqual(rows("SELECT state FROM cards WHERE kind = 'sign_in'"), [{ state: 'expired' }]);
});
