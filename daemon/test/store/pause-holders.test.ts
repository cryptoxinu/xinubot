import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const SQL = readFileSync(
  join(import.meta.dirname, '../../src/store/migrations/0128_pause_holders.sql'),
  'utf8',
);

test('migrate.pause_holders: the pause that was stored becomes the hold of the one who had asked for it', () => {
  const after = (paused: string, by: string | null): unknown => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, created_at INTEGER NOT NULL)',
    );
    const put = db.prepare('INSERT INTO meta (key, value, created_at) VALUES (?, ?, 7)');
    put.run('paused', paused);
    put.run('epoch', '3');
    if (by !== null) put.run('paused_by', by);
    db.exec(SQL);
    const rows = db.prepare("SELECT key, value, created_at FROM meta WHERE key LIKE 'paused_by%'").all();
    db.close();
    return rows.map((r) => [r['key'], r['value'], r['created_at']]);
  };
  for (const [by, holder] of [
    ['update', 'update'],
    ['rollback', 'update'],
    ['restart', 'restart'],
    ['power', 'power'],
    ['way_back', 'owner'],
    ['host', 'owner'],
    ['dev_1', 'owner'],
  ] as const)
    assert.deepEqual(after('1', by), [[`paused_by.${holder}`, by, 7]], by);
  assert.deepEqual(after('0', 'power'), [], 'of a pause that is over nothing stays');
  assert.deepEqual(after('1', null), []);
});
