import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

/**
 * The migrations that make `cards` anew for a kind of their own, with the indexes that the table has by then: those of the
 * migrations before and that of the key. The next one adds its line.
 */
const ANEW = [
  { name: '_model_choices.sql', kind: 'model_picker', before: [], indexes: 6 },
  { name: '_vault_restore.sql', kind: 'secret_form', before: ['model_picker'], indexes: 7 },
];
const FIRST = [
  ...['text', 'question', 'draft', 'approval', 'file', 'progress', 'table', 'trip', 'digest', 'challenge'],
  ...['sign_in', 'proposal', 'grant_renewal', 'notice'],
];
const STATES = ['open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost'];
const COLUMNS =
  'id, thread_id, run_id, kind, state, body, created_by, action_id, labels, resolved_by, resolved_at, created_at';

/** All that the table `cards` holds and is: its rows in their order, its columns, keys, indexes and rules. */
const cardsOf = (db: DatabaseSync, own: string): Record<string, unknown> => {
  const all = (sql: string): unknown[] =>
    db
      .prepare(sql)
      .all()
      .map((r) => ({ ...r }));
  const [table] = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'cards'").all();
  return {
    rows: all(`SELECT ${COLUMNS} FROM cards ORDER BY rowid`),
    columns: all('PRAGMA table_xinfo(cards)'),
    keys: all('PRAGMA foreign_key_list(cards)'),
    indexes: all(
      "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'cards' ORDER BY name",
    ),
    triggers: all("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'cards'"),
    // As it is written, but for the name that SQLite quotes after a change and the one kind that is new.
    rules: String(table?.['sql']).replace('"cards"', 'cards').replace(`, '${own}'`, '').replace(/\s+/g, ' '),
  };
};

for (const { name, kind: own, before: earlier, indexes } of ANEW)
  test(`migration: a filled table of cards is the same after ${name} made it anew: rows, order, columns, indexes, keys`, (t) => {
    const shipped = shippedMigrations();
    const mine = shipped.findIndex((m) => m.name.endsWith(name));
    const old = tempStore(t, { migrations: shipped.slice(0, mine) });
    const threads = [old.thread(), old.thread({ space: 'personal' }), old.thread({ archived: true })];
    const before = old.raw((db) => {
      const put = db.prepare(`INSERT INTO cards (${COLUMNS}) VALUES (${COLUMNS.replace(/\w+/g, '?')})`);
      let n = 0;
      for (const kind of [...FIRST, ...earlier])
        for (const state of STATES) {
          n += 1;
          const isSettled = state !== 'open';
          put.run(
            // Not in the order of the ids, so that the order of the rows is seen to be kept for itself.
            `crd_${String((n * 37) % 1000).padStart(26, '0')}`,
            threads[n % threads.length] ?? '',
            n % 3 === 0 ? null : `run_${n % 7}`,
            ...[
              kind,
              state,
              JSON.stringify({ n, text: `It's "${n}" – ü 🙂\n` }),
              n % 2 === 0 ? 'bot' : 'engine',
            ],
            n % 4 === 0 ? `act_${n}` : null,
            JSON.stringify({ spaces: ['work'], private: n % 5 === 0, untrusted: false, privateSources: [] }),
            isSettled && n % 2 === 0 ? `dev_${n}` : null,
            isSettled ? 1_700_000_000_000 + n : null,
            1_600_000_000_000 - n,
          );
        }
      // With gaps, as a purge leaves them.
      db.exec('DELETE FROM cards WHERE rowid % 11 = 0');
      return cardsOf(db, own);
    });
    assert.ok((before['rows'] as unknown[]).length > 70);
    assert.equal((before['indexes'] as unknown[]).length, indexes);

    const made = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
    made.raw((db) => {
      assert.deepEqual(cardsOf(db, own), before);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.deepEqual({ ...db.prepare('PRAGMA integrity_check').get() }, { integrity_check: 'ok' });
      assert.equal(
        db
          .prepare("SELECT 1 FROM sqlite_schema WHERE name LIKE 'cards_next%' OR sql LIKE '%cards_next%'")
          .get(),
        undefined,
      );
      db.exec('PRAGMA foreign_keys = ON');
      const add = (id: string, thread: string, kind: string): unknown =>
        db
          .prepare(
            `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
           VALUES (?, ?, ?, 'open', '{}', 'engine', '{}', 0)`,
          )
          .run(`crd_${id.padStart(26, 'Z')}`, thread, kind);
      add('A', threads[0] ?? '', own);
      assert.throws(() => add('B', threads[0] ?? '', 'something'), /CHECK/);
      assert.throws(() => add('C', 'thr_nobody', own), /FOREIGN KEY/);
    });
  });

test('migration.automatic: messages and runs of before are as they were, and nothing holds Automatic yet', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_model_automatic.sql'));
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const thread = old.thread();
  const all = (db: DatabaseSync, table: string): unknown[] =>
    db
      .prepare(`SELECT * FROM ${table} ORDER BY id`)
      .all()
      .map((r) => ({ ...r }));
  const before = old.raw((db) => {
    db.prepare(
      `INSERT INTO messages (id, thread_id, role, source, blocks, origin, created_at)
       VALUES (?, ?, 'bot', 'bot', '[]', 'agent', 1)`,
    ).run(`msg_${'0'.repeat(26)}`, thread);
    return all(db, 'messages');
  });
  const made = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  made.raw((db) => {
    assert.deepEqual(
      all(db, 'messages'),
      before.map((m) => ({ ...(m as object), answered_by: null })),
    );
    assert.deepEqual(all(db, 'model_bounds'), []);
    assert.throws(() => db.exec("UPDATE messages SET answered_by = 'no json'"), /CHECK/);
    const put = (id: number): void =>
      void db.prepare('INSERT INTO model_bounds (id, created_at, updated_at) VALUES (?, 0, 0)').run(id);
    put(1);
    assert.throws(() => put(2), /CHECK/, 'there is one row');
    assert.deepEqual({ ...db.prepare('PRAGMA integrity_check').get() }, { integrity_check: 'ok' });
  });
});
