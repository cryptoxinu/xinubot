import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { omit } from '../../src/views/rows.ts';
import { tempStore } from '../support/temp-store.ts';

const STATES = ['open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost'];
const OWN = 'fallback';

const all = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));
const ruleOf = (db: DatabaseSync): string =>
  String(all(db, "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'cards'")[0]?.['sql']);
/** The kinds that the table takes, so that one of a migration before this is never forgotten here. */
const kindsOf = (db: DatabaseSync): string[] =>
  [...(/CHECK \(kind IN \(([^)]*)\)/.exec(ruleOf(db))?.[1] ?? '').matchAll(/'(\w+)'/g)].map(
    (m) => m[1] ?? '',
  );

/** All that the table `cards` holds and is, but for the column that the views give it. */
const cardsOf = (db: DatabaseSync): Record<string, unknown> => ({
  rows: all(db, 'SELECT * FROM cards ORDER BY rowid').map((row) => omit(row, OWN)),
  columns: all(db, 'PRAGMA table_xinfo(cards)').flatMap((c) => (c['name'] === OWN ? [] : [omit(c, 'cid')])),
  keys: all(db, 'PRAGMA foreign_key_list(cards)'),
  others: all(
    db,
    "SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = 'cards' AND type != 'table' ORDER BY name",
  ),
  rules: [...ruleOf(db).matchAll(/\w+ [A-Z][^\n]*CHECK \((?!kind)[^\n]*/g)].map(([rule]) => rule),
});

test('migration.views: a filled table of cards is the same after it was made anew, with one kind and one column more', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_views.sql'));
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const threads = [old.thread(), old.thread({ space: 'personal' }), old.thread({ archived: true })];
  const { before, kinds } = old.raw((db) => {
    const put = db.prepare(
      `INSERT INTO cards (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, resolved_by,
         resolved_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{"private":false}', ?, ?, ?)`,
    );
    let n = 0;
    for (const kind of kindsOf(db))
      for (const state of STATES) {
        n += 1;
        put.run(
          // Not in the order of the ids, so that the order of the rows is seen to be kept for itself.
          `crd_${String((n * 37) % 1000).padStart(26, '0')}`,
          threads[n % threads.length] ?? '',
          n % 3 === 0 ? null : `run_${n % 7}`,
          ...[kind, state, JSON.stringify({ n, text: `It's "${n}" – ü\n` }), n % 2 === 0 ? 'bot' : 'engine'],
          n % 4 === 0 ? `act_${n}` : null,
          state === 'open' ? null : `dev_${n}`,
          state === 'open' ? null : 1_700_000_000_000 + n,
          1_600_000_000_000 - n,
        );
      }
    // With gaps, as a purge leaves them.
    db.exec('DELETE FROM cards WHERE rowid % 11 = 0');
    return { before: cardsOf(db), kinds: kindsOf(db) };
  });
  assert.ok(kinds.includes('model_picker') && !kinds.includes('view'));
  assert.ok((before['rows'] as unknown[]).length > 80);
  assert.ok((before['rules'] as unknown[]).length >= 4);

  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) }).raw((db) => {
    assert.deepEqual(cardsOf(db), before);
    assert.deepEqual(kindsOf(db), [...kinds, 'view']);
    assert.deepEqual(all(db, `SELECT id FROM cards WHERE ${OWN} IS NOT NULL`), []);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    assert.deepEqual(all(db, "SELECT 1 FROM sqlite_schema WHERE sql LIKE '%cards_next%'"), []);
    const add = (id: string, kind: string): unknown =>
      db
        .prepare(
          `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
           VALUES (?, ?, ?, 'open', '{}', 'engine', '{}', 0)`,
        )
        .run(`crd_${id.padStart(26, 'Z')}`, threads[0] ?? '', kind);
    add('A', 'view');
    add('B', 'model_picker');
    assert.throws(() => add('C', 'something'), /CHECK/);
  });
});
