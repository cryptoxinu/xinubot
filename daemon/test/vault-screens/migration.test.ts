import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

test('migration.vault_keys: the table of cards is made anew with every index and trigger that it had', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_vault_keys.sql'));
  const others = (s: ReturnType<typeof tempStore>): unknown[] =>
    s.raw((db) =>
      db
        .prepare(
          "SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = 'cards' AND type != 'table' ORDER BY type, name",
        )
        .all()
        .map((r) => ({ ...r })),
    );
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const before = others(old);
  assert.ok(before.length > 6);
  assert.deepEqual(others(tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) })), before);
});
