import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

const COLUMNS =
  'id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by, resolved_at, created_at';

const all = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));

/** The words that a check of the table allows in a column, as the table itself says them. */
const allowed = (db: DatabaseSync, column: string): string[] => {
  const [table] = all(db, "SELECT sql FROM sqlite_schema WHERE name = 'cards'");
  const list = new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)`).exec(String(table?.['sql']))?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
};

/** All that the table holds and is, and what of the store besides it could be lost with it. */
const cardsOf = (db: DatabaseSync): Record<string, unknown> => {
  const [table] = all(db, "SELECT sql FROM sqlite_schema WHERE name = 'cards'");
  return {
    rows: all(db, `SELECT ${COLUMNS} FROM cards ORDER BY rowid`),
    columns: all(db, 'PRAGMA table_xinfo(cards)'),
    keys: all(db, 'PRAGMA foreign_key_list(cards)'),
    indexes: all(
      db,
      "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'cards' ORDER BY name",
    ),
    views: all(db, 'SELECT * FROM views ORDER BY id'),
    triggers: all(db, "SELECT name, tbl_name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name"),
    // As it is written, but for the name that SQLite quotes after a change and the one kind that is new.
    rules: String(table?.['sql']).replace('"cards"', 'cards').replace(", 'house'", '').replace(/\s+/g, ' '),
  };
};

test('house.migration: a filled table of cards is the same after it was made anew, with every kind of the migrations before', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_house.sql'));
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const threads = [old.thread(), old.thread({ space: 'personal' }), old.thread({ archived: true })];
  const before = old.raw((db) => {
    // Read from the store of the version before, so that a kind which another lane adds is in the test by itself.
    const [kinds, states] = [allowed(db, 'kind'), allowed(db, 'state')];
    assert.ok(kinds.includes('model_picker') && !kinds.includes('house'), kinds.join());
    assert.equal(states.length, 6);
    const put = db.prepare(`INSERT INTO cards (${COLUMNS}) VALUES (${COLUMNS.replace(/\w+/g, '?')})`);
    let n = 0;
    for (const kind of kinds)
      for (const state of states) {
        n += 1;
        const isSettled = state !== 'open';
        put.run(
          // Not in the order of the ids, so that the order of the rows is seen to be kept for itself.
          `crd_${String((n * 37) % 1000).padStart(26, '0')}`,
          threads[n % threads.length] ?? '',
          n % 3 === 0 ? null : `run_${n % 7}`,
          kind,
          state,
          JSON.stringify({ n, text: `It's "${n}" – ü 🙂\n` }),
          n % 2 === 0 ? 'bot' : 'engine',
          n % 4 === 0 ? `act_${n}` : null,
          JSON.stringify({ spaces: ['work'], private: n % 5 === 0, untrusted: false, privateSources: [] }),
          n % 6 === 0 ? `In words: ${n}` : null,
          isSettled && n % 2 === 0 ? `dev_${n}` : null,
          isSettled ? 1_700_000_000_000 + n : null,
          1_600_000_000_000 - n,
        );
      }
    // A view stays through it all, and goes with its card also when the table is another one.
    db.exec(
      `INSERT INTO views (id, bot, space, thread_id, card_id, rev, title, body, labels, origin, created_at)
       SELECT 'vw_' || substr(id, 5), 'main', 'work', thread_id, id, 1, 'A view', '{}', '{}', 'trusted', 1
       FROM cards WHERE kind = 'view'`,
    );
    // With gaps, as a purge leaves them.
    db.exec('DELETE FROM cards WHERE rowid % 11 = 0');
    return cardsOf(db);
  });
  assert.ok((before['rows'] as unknown[]).length > 80);

  const made = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  made.raw((db) => {
    assert.deepEqual(cardsOf(db), before);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    assert.deepEqual(all(db, "SELECT name FROM sqlite_schema WHERE sql LIKE '%cards_next%'"), []);
    const [{ n: views } = { n: 0 }] = all(db, 'SELECT count(*) AS n FROM views');
    assert.ok(Number(views) > 3);
    db.exec("DELETE FROM cards WHERE kind = 'view'");
    assert.deepEqual(all(db, 'SELECT id FROM views'), []);
    db.exec('PRAGMA foreign_keys = ON');
    const add = (id: string, thread: string, kind: string): unknown =>
      db
        .prepare(
          `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
           VALUES (?, ?, ?, 'open', '{}', 'engine', '{}', 0)`,
        )
        .run(`crd_${id.padStart(26, 'Z')}`, thread, kind);
    add('A', threads[0] ?? '', 'house');
    assert.throws(() => add('B', threads[0] ?? '', 'something'), /CHECK/);
    assert.throws(() => add('C', 'thr_nobody', 'house'), /FOREIGN KEY/);
  });
});

test('house.migration: every account is the same after its table was made anew, and its kind is any that code knows', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_things_of_an_account.sql'));
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const [columns, marks] = [
    'id, space, kind, label, origin_url, tier, state, paused, identity_key, binding, generation, rev, config, created_at',
    '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?',
  ];
  const id = (n: number): string => `acc_${String(n).padStart(26, '0')}`;
  const accountsOf = (db: DatabaseSync): Record<string, unknown> => {
    const [table] = all(db, "SELECT sql FROM sqlite_schema WHERE name = 'accounts'");
    return {
      rows: all(db, `SELECT ${columns} FROM accounts ORDER BY rowid`),
      columns: all(db, 'PRAGMA table_xinfo(accounts)'),
      indexes: all(db, "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'accounts'"),
      rules: String(table?.['sql'])
        .replace('"accounts"', 'accounts')
        .replace(/ CHECK \(kind IN \([^)]*\)\)/, '')
        .replace(/\s+/g, ' '),
    };
  };
  const before = old.raw((db) => {
    const put = db.prepare(`INSERT INTO accounts (${columns}) VALUES (${marks})`);
    const kinds = ['suite', 'mail', 'slack', 'site', 'site', 'mcp', 'provider', 'apple_notes'];
    for (const [i, kind] of kinds.entries()) {
      const n = (i * 5) % 8;
      const where = kind === 'site' ? `https://${n}.example` : null;
      const [state, key] = [i % 3 === 0 ? 'needs_sign_in' : 'ok', i % 2 === 0 ? null : `key-${n}`];
      put.run(
        ...([id(n), 'work', kind, `It's "${n}"`, where, i % 3, state, i % 2, key] as const),
        ...([n + 1, n + 2, n + 3, JSON.stringify({ n }), 1_600_000_000_000 - n] as const),
      );
    }
    assert.throws(() => put.run(...row(id(90), 'house_maker')), /CHECK/);
    return accountsOf(db);
  });
  assert.equal((before['rows'] as unknown[]).length, 8);

  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) }).raw((db) => {
    assert.deepEqual(accountsOf(db), before);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    assert.deepEqual(all(db, "SELECT name FROM sqlite_schema WHERE sql LIKE '%REFERENCES accounts%'"), []);
    const put = db.prepare(`INSERT INTO accounts (${columns}) VALUES (${marks})`);
    put.run(...row(id(91), 'house_maker'));
    put.run(...row(id(92), 'site', 'https://one.example'));
    assert.throws(() => put.run(...row(id(93), 'site', 'https://one.example')), /UNIQUE/);
    assert.throws(() => put.run(...row('acc_short', 'mail')), /CHECK/);
  });
});
/** A plain account, in the order of the columns. */
const row = (id: string, kind: string, origin: string | null = null) =>
  [id, 'personal', kind, 'One', origin, null, 'ok', 0, null, 1, 1, 1, '{}', 1] as const;
