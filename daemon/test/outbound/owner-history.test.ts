import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';

test('owner.history: decisions from before the upgrade come after all the old requests', () => {
  const sql = shippedMigrations().find((m) => m.version === 177)?.sql;
  assert.ok(sql);
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE drafts (state TEXT, context TEXT);
      CREATE TABLE events (seq INTEGER PRIMARY KEY);
      INSERT INTO events VALUES (5), (42);
      INSERT INTO drafts VALUES
        ('open', '{"untouched":true}'),
        ('open', '{"untouched":false}'),
        ('open', '{"untouched":true,"touched":true}'),
        ('discarded', '{"untouched":true}'),
        ('handed_off', '{"untouched":true}');
    `);
    db.exec(sql);
    db.exec('INSERT INTO events VALUES (43)');
    const rows = db.prepare("SELECT context ->> 'acted' AS n FROM drafts ORDER BY rowid").all();
    assert.deepEqual(
      rows.map((r) => r['n']),
      [null, 42, 42, 42, 42],
    );
  } finally {
    db.close();
  }
});
