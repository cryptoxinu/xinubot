import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

const id = (kind: string, n: number): string => `${kind}_${String(n).padStart(26, '0')}`;
const COLUMNS =
  'id, space, kind, label, origin_url, state, paused, identity_key, binding, generation, rev, config, created_at';

const rowsOf = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));
const accountsOf = (db: DatabaseSync): Record<string, unknown>[] =>
  rowsOf(db, `SELECT rowid, ${COLUMNS} FROM accounts ORDER BY rowid`);
const indexesOf = (db: DatabaseSync): Record<string, unknown>[] =>
  rowsOf(
    db,
    "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name IN ('accounts', 'runs') ORDER BY name",
  );

test('sign_ins.migrated: every account and run of a daemon that was in use goes on as it was', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_one_sign_in.sql'));
  assert.ok(mine > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const threads = [old.thread(), old.thread()];
  const before = old.raw((db) => {
    const account = db.prepare(
      `INSERT INTO accounts (id, space, kind, label, origin_url, tier, state, paused, identity_key, binding, generation,
         rev, config, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const site = 'https://shop.example.com';
    // Not in the order of their names, and with the same time: what is listed keeps its order all the same.
    account.run(id('acc', 3), 'work', 'site', 'Shop', site, 0, 'ok', 0, 'site:robin', 4, 7, 9, '{"a":1}', 5);
    account.run(
      id('acc', 1),
      'personal',
      'site',
      'Shop',
      site,
      1,
      'needs_sign_in',
      1,
      null,
      1,
      1,
      2,
      '{}',
      5,
    );
    account.run(id('acc', 2), 'work', 'telegram', 'Bot', null, null, 'removing', 0, 'tg:1', 2, 3, 1, '{}', 5);
    const run = db.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, origin, model, lane,
         budget_micro, spent_micro, generation, created_at)
       VALUES (?, ?, ?, ?, 'primary', 'work', ?, 'ask', 1, ?, ?, '', 'native', 0, 0, 0, 1)`,
    );
    run.run(id('run', 1), id('run', 1), null, threads[0] ?? '', 'owner', 'running', 'owner');
    run.run(id('run', 2), id('run', 1), id('run', 1), threads[0] ?? '', 'bot', 'queued', 'owner');
    run.run(id('run', 3), id('run', 3), null, threads[1] ?? '', 'automation', 'queued', 'other');
    return {
      accounts: accountsOf(db),
      runs: rowsOf(db, 'SELECT * FROM runs ORDER BY id'),
      indexes: indexesOf(db),
    };
  });

  const made = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  made.raw((db) => {
    assert.deepEqual(accountsOf(db), before.accounts);
    assert.ok(!rowsOf(db, 'PRAGMA table_info(accounts)').some((c) => c['name'] === 'tier'));
    assert.deepEqual(indexesOf(db), before.indexes);
    assert.deepEqual(rowsOf(db, 'PRAGMA foreign_key_check'), []);
    const runs = rowsOf(db, 'SELECT * FROM runs ORDER BY id');
    assert.deepEqual(
      runs,
      before.runs.map((r) => ({ ...r, is_origin_said: 1 })),
    );
    // What was said of a run from before is said: also of one that waited while the daemon was updated.
    const say = db.prepare("UPDATE runs SET origin = 'owner', is_origin_said = 1 WHERE id = ?");
    assert.throws(() => say.run(id('run', 3)), /where a run comes from is fixed/);
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO accounts (${COLUMNS}) SELECT 'acc_${'9'.repeat(26)}', space, kind, label, origin_url,
        state, paused, NULL, binding, generation, rev, config, created_at FROM accounts WHERE id = ?`,
          )
          .run(id('acc', 3)),
      /UNIQUE/,
      'one account for a site in a space',
    );
  });
});
