import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../../src/store/migrate.ts';
import { tempStore } from '../../support/temp-store.ts';

const all = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));
const id = (n: number): string => `acc_${String((n * 37) % 100).padStart(26, '0')}`;
/** The rows, and all that the table is besides the one kind that is new. */
const accountsOf = (db: DatabaseSync): Record<string, unknown> => {
  const [table] = all(db, "SELECT sql FROM sqlite_schema WHERE name = 'accounts'");
  return {
    rows: all(db, 'SELECT * FROM accounts ORDER BY rowid'),
    columns: all(db, 'PRAGMA table_xinfo(accounts)'),
    indexes: all(
      db,
      "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'accounts' ORDER BY name",
    ),
    rules: String(table?.['sql'])
      .replace('"accounts"', 'accounts')
      .replace("'files', ", '')
      .replace(/\s+/g, ' '),
  };
};

test('files.migration: every account is the same after the table was made anew, and one with files fits in', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_accounts_of_files.sql'));
  assert.ok(mine > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const kinds = ['suite', 'mail', 'calendar', 'contacts', 'slack', 'telegram', 'site', 'mcp', 'provider'];
  const put = (db: DatabaseSync, n: number, kind: string, origin: string | null = null): unknown =>
    db
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, origin_url, tier, state, paused, identity_key, binding,
           generation, rev, config, created_at) VALUES (?, 'work', ?, ?, ?, ?, 'ok', ?, ?, ?, 2, 3, ?, ?)`,
      )
      .run(
        ...[id(n), kind, `It's "${n}" – ü`, origin, n % 3 === 0 ? null : n % 3, n % 2],
        ...[n % 2 === 0 ? `key-${n}` : null, n, JSON.stringify({ n }), 1_600_000_000_000 - n],
      );
  const before = old.raw((db) => {
    for (const [n, kind] of kinds.entries())
      put(db, n + 1, kind, kind === 'site' ? 'https://example.com' : null);
    assert.throws(() => put(db, 50, 'files'), /CHECK/);
    db.prepare('DELETE FROM accounts WHERE id = ?').run(id(4));
    db.prepare("INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, 'a', '1', 1)").run(
      id(2),
    );
    return accountsOf(db);
  });
  assert.equal((before['rows'] as unknown[]).length, 8);

  const made = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  made.raw((db) => {
    assert.deepEqual(accountsOf(db), before);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    assert.equal(all(db, 'SELECT account_id FROM cursors').length, 1);
    put(db, 50, 'files');
    assert.throws(() => put(db, 51, 'something'), /CHECK/);
    assert.throws(() => put(db, 52, 'site', 'https://example.com'), /UNIQUE/);
  });
});
