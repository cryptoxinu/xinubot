import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

const all = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));
const tableOf = (db: DatabaseSync): string =>
  String(all(db, "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'cards'")[0]?.['sql']);
const allowed = (db: DatabaseSync, column: string): string[] => {
  const list = new RegExp(`CHECK \\(${column} IN \\(([^)]*)\\)`).exec(tableOf(db))?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
};
/** All that the table holds and is. */
const cardsOf = (db: DatabaseSync): Record<string, unknown> => ({
  rows: all(db, 'SELECT rowid AS at, * FROM cards ORDER BY rowid'),
  columns: all(db, 'PRAGMA table_xinfo(cards)'),
  keys: all(db, 'PRAGMA foreign_key_list(cards)'),
  indexes: all(
    db,
    "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'cards' ORDER BY name",
  ),
  views: all(db, 'SELECT * FROM views ORDER BY id'),
  // The table of the calls is new, and so is its own.
  triggers: all(
    db,
    "SELECT name, tbl_name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name <> 'calls' ORDER BY name",
  ),
  // As it is written, but for the name that SQLite quotes after a change, the notes and the one kind that is new.
  rules: tableOf(db)
    .replace('"cards"', 'cards')
    .replace(/,\s*'call'/, '')
    .replace(/--.*$/gm, '')
    .replace(/\s+/g, ' '),
});

test('calls.migration: a home of before opens with every card where it was, of every kind and state, and with its views', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_calls.sql'));
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const threads = [old.thread(), old.thread({ space: 'personal' }), old.thread({ archived: true })];
  const before = old.raw((db) => {
    const [kinds, states] = [allowed(db, 'kind'), allowed(db, 'state')];
    assert.ok(
      ['errand', 'secret_form'].every((x) => kinds.includes(x)) && !kinds.includes('call'),
      kinds.join(),
    );
    const put = db.prepare(
      `INSERT INTO cards (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by,
         resolved_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let n = 0;
    for (const kind of kinds)
      for (const state of states) {
        n += 1;
        const end = state === 'open' ? null : 1_700_000_000_000 + n;
        put.run(
          // Not in the order of the ids, so that the order of the rows is seen to be kept for itself.
          `crd_${String((n * 37) % 1009).padStart(26, '0')}`,
          threads[n % threads.length] ?? '',
          ...[n % 3 === 0 ? null : `run_${n % 7}`, kind, state],
          JSON.stringify({ n, text: `It's "${n}" – ü 🙂\n`, blob: `b${n}` }),
          ...[n % 2 === 0 ? 'bot' : 'engine', n % 4 === 0 ? `act_${n}` : null],
          JSON.stringify({ spaces: ['work'], private: n % 5 === 0, untrusted: false, privateSources: [] }),
          ...[n % 6 === 0 ? `In words: ${n}` : null, end === null ? null : `dev_${n}`, end],
          1_600_000_000_000 - n,
        );
      }
    db.exec(
      `INSERT INTO views (id, bot, space, thread_id, card_id, rev, title, body, labels, origin, created_at)
       SELECT 'vw_' || substr(id, 5), 'main', 'work', thread_id, id, 1, 'A view', '{}', '{}', 'trusted', 1
       FROM cards WHERE kind = 'view'`,
    );
    // With gaps, as a purge leaves them: whoever knows a card by its place still finds it there.
    db.exec('DELETE FROM cards WHERE rowid % 11 = 0');
    return cardsOf(db);
  });
  assert.ok((before['rows'] as unknown[]).length > 100);

  const made = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  made.raw((db) => {
    assert.deepEqual(cardsOf(db), before);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    assert.deepEqual(all(db, "SELECT name FROM sqlite_schema WHERE sql LIKE '%cards_next%'"), []);
    db.exec("DELETE FROM cards WHERE kind = 'view'");
    assert.deepEqual(all(db, 'SELECT id FROM views'), []);
    const add = (id: string, kind: string): unknown =>
      db
        .prepare(
          `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
           VALUES (?, ?, ?, 'open', '{}', 'engine', '{}', 0)`,
        )
        .run(`crd_${id.padStart(26, 'Z')}`, threads[0] ?? '', kind);
    add('A', 'call');
    assert.throws(() => add('B', 'something'), /CHECK/);
  });
});

function putCard(db: DatabaseSync, thread: string, n: number, kind: string): void {
  db.prepare(
    `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
     VALUES (?, ?, ?, 'open', '{}', 'engine', '{}', 1)`,
  ).run(`crd_${String(n).padStart(26, '0')}`, thread, kind);
}

test('calls.migration_late: a home with later migrations up to the next rebuild of cards gets calls and keeps its cards', (t) => {
  // 0238 rebuilds cards from the schema of 0110. Every build with this version of 0238 already had 0110.
  const beforeFinds = shippedMigrations().filter((m) => m.version < 238);
  const others = beforeFinds.filter((m) => !m.name.endsWith('_calls.sql'));
  assert.equal(others.length, beforeFinds.length - 1);
  assert.ok((others.at(-1)?.version ?? 0) > 110, 'one of a higher number has run already');
  const old = tempStore(t, { migrations: others });
  const thread = old.thread();
  const before = old.raw((db) => {
    for (const [n, kind] of allowed(db, 'kind').entries()) putCard(db, thread, n, kind);
    return cardsOf(db);
  });
  const made = tempStore(t, { dir: old.dir, migrations: beforeFinds });
  made.raw((db) => {
    assert.deepEqual(cardsOf(db), before);
    assert.ok(allowed(db, 'kind').includes('call'));
    assert.deepEqual(all(db, 'SELECT * FROM calls'), []);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
  });
});

test('calls.migration_in_order: a home with every migration keeps both call and find cards', (t) => {
  const shipped = shippedMigrations();
  const calls = tempStore(t, { migrations: shipped.filter((m) => m.version < 238) });
  const thread = calls.thread();
  calls.raw((db) => putCard(db, thread, 1, 'call'));
  const finds = tempStore(t, { dir: calls.dir, migrations: shipped.filter((m) => m.version <= 238) });
  finds.raw((db) => putCard(db, thread, 2, 'find'));
  const current = tempStore(t, { dir: calls.dir, migrations: shipped });
  current.raw((db) => {
    assert.deepEqual(all(db, 'SELECT kind FROM cards ORDER BY rowid'), [{ kind: 'call' }, { kind: 'find' }]);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
  });
});
