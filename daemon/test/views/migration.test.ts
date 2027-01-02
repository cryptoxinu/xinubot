import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { validateView } from '@xinu/proto/validators';
import { cardOf as opinion } from '../../src/second-opinion/card.ts';
import { migrationConflict, migrationRecords, shippedMigrations } from '../../src/store/migrate.ts';
import { omit } from '../../src/views/rows.ts';
import { isOfCode, readRevision } from '../../src/views/store.ts';
import { tempStore } from '../support/temp-store.ts';
import { viewOf } from './support.ts';

const STATES = ['open', 'resolved', 'expired', 'superseded', 'dismissed', 'lost'];
const OWN = 'fallback';
const TRIGGER = 'views_of_card';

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

/** The indexes and the triggers of the table. */
const others = (db: DatabaseSync): Record<string, unknown>[] =>
  all(
    db,
    "SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = 'cards' AND type != 'table' ORDER BY type, name",
  );

/** All that the table `cards` holds and is, but for the column that the views give it. */
const cardsOf = (db: DatabaseSync): Record<string, unknown> => ({
  rows: all(db, 'SELECT * FROM cards ORDER BY rowid').map((row) => omit(row, OWN)),
  columns: all(db, 'PRAGMA table_xinfo(cards)').flatMap((c) => (c['name'] === OWN ? [] : [omit(c, 'cid')])),
  keys: all(db, 'PRAGMA foreign_key_list(cards)'),
  others: others(db).filter((o) => o['name'] !== TRIGGER),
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

const viewId = (n: number): string => `vw_${String(n).padStart(26, '0')}`;
const cardId = (n: number): string => `crd_${String(n).padStart(26, '0')}`;
/** A card with its view, a revision and what stands in its controls. */
function putView(db: DatabaseSync, thread: string, n: number, keptAt: number | null = null): void {
  db.prepare(
    `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
     VALUES (?, ?, 'view', 'open', '{}', 'bot', '{}', 0)`,
  ).run(cardId(n), thread);
  db.prepare(
    `INSERT INTO views (id, bot, space, thread_id, card_id, rev, title, body, labels, origin, kept_at, created_at)
     VALUES (?, 'main', 'work', ?, ?, 1, 'A view', '{}', '{}', 'trusted', ?, 0)`,
  ).run(viewId(n), thread, cardId(n), keptAt);
  db.prepare("INSERT INTO view_revs VALUES (?, 1, '{}', 'bot', 'made', 0)").run(viewId(n));
  db.prepare("INSERT INTO view_state VALUES (?, '{}', 1, 0)").run(viewId(n));
}
const TABLES = ['cards', 'views', 'view_revs', 'view_state'];
const contents = (db: DatabaseSync): unknown => TABLES.map((name) => all(db, `SELECT * FROM ${name}`));

test('migration.views: a later store gains examples and the live index without losing its cards', (t) => {
  const shipped = shippedMigrations();
  const lane = new Set(['0055_view_examples.sql', '0066_live_views.sql']);
  const old = tempStore(t, { migrations: shipped.filter((m) => !lane.has(m.name)) });
  const thread = old.thread();
  const before = old.raw((db) => {
    putView(db, thread, 1);
    putView(db, thread, 2, 5);
    const body = JSON.stringify({ sources: [{ id: 'due', name: 'reminders' }] });
    db.prepare('UPDATE views SET body = ? WHERE id = ?').run(body, viewId(2));
    return contents(db);
  });
  tempStore(t, { dir: old.dir, migrations: shipped }).raw((db) => {
    assert.deepEqual(contents(db), before);
    assert.deepEqual(all(db, 'SELECT * FROM view_examples'), []);
    const live = `SELECT id FROM views INDEXED BY views_with_sources
                  WHERE json_type(body, '$.sources') IS NOT NULL`;
    assert.deepEqual(all(db, live), [{ id: viewId(2) }]);
    db.exec('PRAGMA foreign_keys = ON');
    const add = db.prepare('INSERT INTO view_examples VALUES (?, ?, ?, ?, ?, ?)');
    add.run(viewId(2), 'main', 'msg_2', 'What is due?', 1, 5);
    db.prepare('DELETE FROM views WHERE id = ?').run(viewId(2));
    assert.deepEqual(all(db, 'SELECT * FROM view_examples'), []);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
  });
});

test('migration.views: `cards` can be made anew once more on top of a stored view, and nothing is lost', (t) => {
  const shipped = shippedMigrations();
  const old = tempStore(t);
  const thread = old.thread();
  const { before, things, sql } = old.raw((db) => {
    putView(db, thread, 1);
    putView(db, thread, 2, 5);
    const made = others(db).flatMap((o) => (typeof o['sql'] === 'string' ? [`${o['sql']};`] : []));
    const table = ruleOf(db).replace(/^CREATE TABLE "?cards"?/, 'CREATE TABLE cards_next');
    assert.match(table, /^CREATE TABLE cards_next/);
    // The recipe of 0010: a new table, its rows, and every index and trigger of the old one.
    const recipe = [
      `${table};`,
      'INSERT INTO cards_next SELECT * FROM cards ORDER BY rowid;',
      ...['DROP TABLE cards;', 'ALTER TABLE cards_next RENAME TO cards;', ...made],
    ];
    return { before: contents(db), things: others(db), sql: recipe.join('\n') };
  });
  const version = Math.max(...shipped.map((m) => m.version)) + 1;
  const next = { version, name: `${String(version).padStart(4, '0')}_again.sql`, sql };
  tempStore(t, { dir: old.dir, migrations: [...shipped, next] }).raw((db) => {
    assert.deepEqual(contents(db), before);
    assert.deepEqual(others(db), things);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
  });
});

test('migration.views: after all migrations a dropped card takes its view with it, and leaves one that is kept', (t) => {
  const s = tempStore(t);
  const thread = s.thread();
  s.raw((db) => {
    db.exec('PRAGMA foreign_keys = ON');
    for (const n of [1, 2]) putView(db, thread, n);
    putView(db, thread, 3, 5);
    db.exec(`DELETE FROM cards WHERE id IN ('${cardId(1)}', '${cardId(3)}')`);
    const left = [viewId(2), viewId(3)];
    assert.deepEqual(
      all(db, 'SELECT id FROM views ORDER BY id').map((r) => r['id']),
      left,
    );
    for (const table of ['view_revs', 'view_state'])
      assert.deepEqual(
        all(db, `SELECT view_id FROM ${table} ORDER BY view_id`).map((r) => r['view_id']),
        left,
        table,
      );
    for (const table of ['views', 'view_revs', 'view_state'])
      assert.ok(
        all(db, `PRAGMA foreign_key_list(${table})`).every((k) => k['table'] !== 'cards'),
        table,
      );
  });
});

test('migration.views: the card decides who made the view even after removal and pruning', (t) => {
  const shipped = shippedMigrations();
  const before = shipped.filter((m) => m.version < 79);
  const old = tempStore(t, { migrations: before });
  const thread = old.thread();
  const bodies = old.raw((db) => {
    assert.equal(all(db, "SELECT name FROM pragma_table_info('views') WHERE name = 'created_by'").length, 0);
    for (const n of [1, 2]) {
      putView(db, thread, n, 5);
      const id = viewId(n);
      const whole = viewOf([{ type: 'text', text: 'A trip' }], { id, rev: 12 });
      db.prepare('UPDATE views SET rev = 12, body = ?, removed_at = ? WHERE id = ?').run(
        JSON.stringify(whole),
        n === 1 ? null : 6,
        id,
      );
      // Only an owner revision remains. The card wins even over a contrary marker.
      const version = { ...whole, rev: 10, createdBy: n === 1 ? 'engine' : 'bot' };
      db.prepare("UPDATE view_revs SET rev = 12, by = 'owner', body = ? WHERE view_id = ?").run(
        JSON.stringify(version),
        id,
      );
    }
    db.prepare("UPDATE cards SET created_by = 'engine' WHERE id = ?").run(cardId(2));
    const expected = all(db, 'SELECT id, body, removed_at FROM views ORDER BY id');
    // Bringing back a marked revision on an older daemon could also put the key in the current view.
    db.prepare("UPDATE views SET body = json_set(body, '$.createdBy', 'engine') WHERE id = ?").run(viewId(2));
    return expected;
  });
  const next = tempStore(t, { dir: old.dir, migrations: shipped });
  next.raw((db) => {
    assert.deepEqual(all(db, 'SELECT id, body, removed_at FROM views ORDER BY id'), bodies);
    assert.throws(() => db.exec("UPDATE views SET created_by = 'owner'"), /CHECK/);
    assert.throws(() => db.exec('UPDATE views SET created_by = NULL'), /NOT NULL/);
    db.exec('DELETE FROM cards');
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    for (const row of all(db, 'SELECT body FROM view_revs')) {
      const body: unknown = JSON.parse(String(row['body']));
      assert.ok(validateView(body));
      assert.equal(body.rev, 10);
    }
  });
  next.reopen();
  next.store.readTx((r) => {
    assert.match(migrationConflict(migrationRecords(r), before) ?? '', /migration 79/);
    assert.equal(isOfCode(r, viewId(1)), false);
    assert.equal(isOfCode(r, viewId(2)), true);
    assert.equal(readRevision(r, viewId(2), 12)?.whole.rev, 12);
  });
});

test('migration.views: kept views that lost their cards before the upgrade keep their edit rights', (t) => {
  const shipped = shippedMigrations();
  const old = tempStore(t, { migrations: shipped.filter((m) => m.version < 79) });
  const thread = old.thread();
  const { view } = opinion({
    first: { name: 'One', answer: 'Train.' },
    second: { name: 'Two', answer: 'Bus.' },
    compared: null,
    files: 0,
    untrusted: false,
  });
  old.raw((db) => {
    const put = (n: number, rev: number, marker?: 'engine' | 'bot'): void => {
      putView(db, thread, n, 5);
      const id = viewId(n);
      const whole =
        n === 3
          ? { v: 1, id, rev, ...view }
          : viewOf([{ type: 'text', text: 'By train' }], { id, rev, title: view.title });
      db.prepare('UPDATE views SET rev = ?, title = ?, body = ? WHERE id = ?').run(
        rev,
        whole.title,
        JSON.stringify(whole),
        id,
      );
      db.prepare('UPDATE view_revs SET rev = ?, by = ?, body = ? WHERE view_id = ?').run(
        rev,
        rev === 1 ? 'code' : 'owner',
        JSON.stringify({ ...whole, createdBy: marker }),
        id,
      );
    };
    put(1, 1);
    put(2, 14);
    put(3, 1);
    put(4, 1, 'engine');
    put(5, 1, 'bot');
    put(6, 12, 'engine');
    const card = { id: cardId(6), kind: 'view', createdBy: 'bot', body: { viewId: viewId(6), rev: 1 } };
    db.prepare(
      `INSERT INTO events (thread_id, tseq, type, payload, at, created_at)
       VALUES (?, 1, 'card.created', ?, 0, 0)`,
    ).run(thread, JSON.stringify({ card }));
    db.exec('DELETE FROM cards');
  });
  const next = tempStore(t, { dir: old.dir, migrations: shipped });
  next.store.readTx((r) => {
    assert.equal(isOfCode(r, viewId(1)), false, 'a tool wrote the bot’s first revision');
    assert.equal(isOfCode(r, viewId(2)), false, 'only the owner’s revision remains');
    assert.equal(isOfCode(r, viewId(3)), true, 'a comparison from before the marker');
    assert.equal(isOfCode(r, viewId(4)), true, 'a recorded engine creator');
    assert.equal(isOfCode(r, viewId(5)), false, 'a recorded bot creator');
    assert.equal(isOfCode(r, viewId(6)), false, 'the card event wins over a guess made after pruning');
    const revisions = r.prepare('SELECT body FROM view_revs').all();
    assert.equal(revisions.length, 6);
    for (const row of revisions) assert.ok(validateView(JSON.parse(String(row['body']))));
  });
});

test('migration.views: a bot keeps a view shaped like a comparison if its first revision is still there', (t) => {
  const shipped = shippedMigrations();
  const old = tempStore(t, { migrations: shipped.filter((m) => m.version < 79) });
  const thread = old.thread();
  const blocks = [
    { type: 'list', id: 'both', rows: [{ title: 'Train' }, { title: 'Bus' }] },
    { type: 'text', id: 'note', text: 'Both leave in the morning.' },
    { type: 'text', id: 'whole', text: 'The train is faster.' },
  ];
  old.raw((db) => {
    const put = (n: number, by: 'bot' | 'code', rev: number, first: number): void => {
      putView(db, thread, n, 5);
      const id = viewId(n);
      const whole = viewOf(blocks, { id, rev, title: 'Two ways', lead: 'both' });
      db.prepare('UPDATE views SET rev = ?, title = ?, body = ? WHERE id = ?').run(
        rev,
        whole.title,
        JSON.stringify(whole),
        id,
      );
      db.prepare('UPDATE view_revs SET rev = ?, by = ?, body = ? WHERE view_id = ?').run(
        rev,
        by,
        JSON.stringify({ ...whole, rev: first }),
        id,
      );
    };
    put(1, 'bot', 1, 1);
    put(2, 'bot', 5, 1);
    put(3, 'code', 1, 1);
    put(4, 'bot', 12, 12);
    db.exec('DELETE FROM cards');
    assert.deepEqual(all(db, "SELECT type FROM events WHERE type = 'card.created'"), []);
  });
  const next = tempStore(t, { dir: old.dir, migrations: shipped });
  next.store.readTx((r) => {
    assert.equal(isOfCode(r, viewId(1)), false, 'the bot’s first revision remains');
    assert.equal(isOfCode(r, viewId(2)), false, 'the bot’s first revision was redrawn');
    assert.equal(isOfCode(r, viewId(3)), true, 'the engine’s first revision remains');
    assert.equal(isOfCode(r, viewId(4)), true, 'a later change by a bot does not say who made the view');
  });
});
