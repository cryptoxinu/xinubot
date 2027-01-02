import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Visibility } from '../../src/gateway/private.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { tempStore } from '../support/temp-store.ts';

/** The kinds of cards that came after the number 26, and before the vault's form. */
const LATER = ['mandate', 'reminder', 'files', 'errand', 'screen_help'];
const [VAULT, FORM] = ['0026_vault_restore.sql', '0092_vault_form.sql'];

const all = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));

/** Every table as it is now: its columns in the order of their names, for a late one stands behind the others. */
const shapeOf = (db: DatabaseSync): unknown =>
  all(db, "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' ORDER BY name").map(
    ({ name }) => [
      name,
      all(
        db,
        `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_xinfo('${String(name)}') ORDER BY name`,
      ),
      all(
        db,
        `SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = '${String(name)}' AND type <> 'table' ORDER BY type, name`,
      ),
    ],
  );
const cardsOf = (db: DatabaseSync): unknown => all(db, 'SELECT rowid, * FROM cards ORDER BY rowid');

const putCard = (db: DatabaseSync, n: number, thread: string, kind: string): void =>
  void db
    .prepare(
      `INSERT INTO cards (id, thread_id, run_id, kind, state, body, created_by, action_id, labels, fallback, resolved_by,
         resolved_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'bot', ?, '{"private":false}', ?, ?, ?, ?)`,
    )
    .run(
      // Not in the order of the ids, so that the order of the rows is seen to be kept for itself.
      ...[`crd_${String((n * 37) % 101).padStart(26, '0')}`, thread, n % 2 === 0 ? null : `run_${n}`, kind],
      ...[n % 2 === 0 ? 'open' : 'resolved', JSON.stringify({ n, text: `It's "${n}" – ü 🙂` })],
      ...[n % 3 === 0 ? `act_${n}` : null, n % 4 === 0 ? 'In words' : null],
      ...[n % 2 === 0 ? null : `dev_${n}`, n % 2 === 0 ? null : 1_700_000_000_000 + n, 1_600_000_000_000 - n],
    );

test('migration.vault_late: a home of before takes the vault late, and keeps every card of the kinds that came since', (t) => {
  const shipped = shippedMigrations();
  const old = tempStore(t, { migrations: shipped.filter((m) => m.version <= 79 && m.name !== VAULT) });
  const thread = old.thread();
  const before = old.raw((db) => {
    assert.deepEqual(all(db, "SELECT 1 FROM sqlite_schema WHERE name = 'vault_keys'"), []);
    for (const [n, kind] of [...LATER, ...LATER].entries()) putCard(db, n, thread, kind);
    // With gaps, as a purge leaves them.
    db.exec('DELETE FROM cards WHERE rowid = 4');
    db.prepare(
      `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state, origin,
         created_at, updated_at)
       VALUES (?, 'personal', 'wifi', 'The cabin', '[]', '[]', '{}', '{}', 1, 'ask', 'provisional', 'owner', 5, 5)`,
    ).run(`itm_${'0'.repeat(26)}`);
    return cardsOf(db);
  });
  old.close();

  const now = tempStore(t, { dir: old.dir });
  const late = now.raw((db) => {
    assert.deepEqual(cardsOf(db), before);
    assert.deepEqual(
      all(db, 'SELECT title, choice, choice_count, choice_state, choice_asked, held_names FROM vault_items'),
      [
        {
          ...{ title: 'The cabin', choice: 'ask', choice_count: 0, choice_state: 'held', choice_asked: 0 },
          held_names: null,
        },
      ],
    );
    for (const [i, kind] of [...LATER, 'secret_form'].entries()) putCard(db, 50 + i, thread, kind);
    assert.throws(() => putCard(db, 60, thread, 'something'), /CHECK/);
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    return shapeOf(db);
  });
  now.reopen();
  // A new home, where 26 runs in its turn, is the same but for the order of the columns.
  assert.deepEqual(
    late,
    tempStore(t).raw((db) => shapeOf(db)),
  );
});

test('migration.vault_new: in a new home every kind of card is taken, that of the form too', (t) => {
  const s = tempStore(t);
  const thread = s.thread();
  s.raw((db) => {
    for (const [n, kind] of [...LATER, 'secret_form'].entries()) putCard(db, n, thread, kind);
    assert.equal(all(db, 'SELECT 1 FROM cards').length, LATER.length + 1);
    assert.deepEqual(all(db, 'SELECT 1 FROM vault_keys UNION ALL SELECT 1 FROM vault_asks'), []);
  });
});

test('migration.vault_form: the table of the cards is as it was, with every index and trigger, but for the one kind', (t) => {
  const shipped = shippedMigrations();
  const rulesOf = (db: DatabaseSync): unknown =>
    all(db, "SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = 'cards' ORDER BY type, name").map(
      ({ type, name, sql }) => [
        ...[type, name],
        String(sql).replace('"cards"', 'cards').replace(", 'secret_form'", '').replace(/\s+/g, ' '),
      ],
    );
  const old = tempStore(t, { migrations: shipped.filter((m) => m.name !== FORM && m.version < 92) });
  const before = old.raw(rulesOf);
  old.close();
  tempStore(t, { dir: old.dir, migrations: shipped.filter((m) => m.version <= 92) }).raw((db) => {
    assert.deepEqual(rulesOf(db), before);
    assert.deepEqual(all(db, "SELECT name FROM sqlite_schema WHERE sql LIKE '%cards_next%'"), []);
  });
});

test('migration.vault_version_thread: a repeated value keeps its origin and a lost card stays unknown', (t) => {
  const old = tempStore(t, { migrations: shippedMigrations().filter((m) => m.version < 197) });
  const [shared, own] = [old.thread(), old.thread()];
  const item = old.newId('itm');
  old.raw((db) => {
    db.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run(old.newId('dev'), own);
    putCard(db, 1, shared, 'secret_form');
    putCard(db, 2, own, 'secret_form');
    putCard(db, 3, shared, 'secret_form');
    db.prepare(
      `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state, origin,
         created_at, updated_at)
       VALUES (?, 'work', 'wifi', 'The cabin', '[]', '[]', '{}', '{}', 2, 'ask', 'provisional', 'owner', 5, 5)`,
    ).run(item);
    for (const version of [1, 2, 3, 4])
      db.prepare(
        `INSERT INTO vault_versions (item_id, version, envelope, fields, hint, plain, created_at)
         VALUES (?, ?, '{}', '[]', '{}', '{}', 5)`,
      ).run(item, version);
    const take = db.prepare(
      `INSERT INTO vault_takes (source, item_id, version, how, said, created_at) VALUES (?, ?, ?, ?, '', 5)`,
    );
    const cards = all(db, 'SELECT id FROM cards ORDER BY rowid').map((c) => String(c['id']));
    take.run(cards[0] ?? '', item, 1, 'new');
    take.run(cards[1] ?? '', item, 2, 'version');
    take.run(cards[2] ?? '', item, 2, 'same');
    take.run('missing', item, 3, 'version');
    // The old writer named the direct save but copied a chip whose version it did not record.
    const payload = { chip: { item, kind: 'wifi', title: 'The cabin', hint: {} }, version: 4 };
    db.prepare(
      "INSERT INTO events (seq, type, payload, at, created_at) VALUES (1, 'vault.changed', ?, 5, 5)",
    ).run(JSON.stringify(payload));
  });
  const now = tempStore(t, { dir: old.dir });
  const [change] = now.store.readEvents({ after: 0, limit: 1 });
  assert.ok(change?.type === 'vault.changed');
  assert.equal(
    now.store.readTx((r) => new Visibility(r, now.newId('dev')).event(change)),
    false,
  );
  now.raw((db) => {
    assert.deepEqual(
      all(db, 'SELECT source_thread FROM vault_versions ORDER BY version').map((v) => v['source_thread']),
      [shared, own, null, ''],
    );
  });
});

for (const version of [197, 202])
  test(`migration.vault_survivor: upgrade from ${version} follows the remaining take`, (t) => {
    const old = tempStore(t, { migrations: shippedMigrations().filter((m) => m.version <= version) });
    const [shared, own] = [old.thread(), old.thread()];
    const [item, owner, other] = [old.newId('itm'), old.newId('dev'), old.newId('dev')];
    old.raw((db) => {
      db.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run(owner, own);
      putCard(db, 1, own, 'secret_form');
      const source = String(all(db, 'SELECT id FROM cards')[0]?.['id']);
      db.prepare(
        `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state,
           origin, created_at, updated_at)
         VALUES (?, 'work', 'wifi', 'Oak', '[]', '[]', '{}', '{}', 1, 'ask', 'provisional', 'owner', 5, 5)`,
      ).run(item);
      for (const n of [1, 2])
        db.prepare(
          `INSERT INTO vault_versions (item_id, version, envelope, fields, hint, plain, created_at, source_thread)
           VALUES (?, ?, '{}', '[]', '{}', '{}', 5, ?)`,
        ).run(item, n, shared);
      const take = db.prepare(
        `INSERT INTO vault_takes (source, item_id, version, how, said, created_at)
         VALUES (?, ?, ?, ?, '', 5)`,
      );
      take.run(source, item, 1, 'new');
      take.run('lost', item, 2, 'version');
    });
    old.close();
    const now = tempStore(t, { dir: old.dir });
    const sees = (device: string, n: number) =>
      now.store.readTx((r) => new Visibility(r, device).vault(item, n));
    assert.deepEqual([sees(owner, 1), sees(other, 1), sees(other, 2)], [true, false, false]);
  });

for (const version of [196, 205])
  test(`migration.vault_lost_source: upgrade from ${version} finds the talk where several saves agree`, (t) => {
    const old = tempStore(t, { migrations: shippedMigrations().filter((m) => m.version <= version) });
    const [shared, one, two, others] = [old.thread(), old.thread(), old.thread(), old.thread()];
    const [item, owner, other] = [old.newId('itm'), old.newId('dev'), old.newId('dev')];
    const cases: [thread: string, how: string][][] = [
      [
        [one, 'version'],
        [two, 'version'],
      ],
      [
        [one, 'version'],
        [shared, 'version'],
      ],
      [
        [one, 'version'],
        [others, 'version'],
      ],
      // A value that waits is no proof that everybody may see it.
      [
        [one, 'version'],
        [shared, 'pending'],
      ],
      [
        [one, 'version'],
        ['lost', 'version'],
      ],
    ];
    old.raw((db) => {
      const set = db.prepare('UPDATE threads SET private_to = ? WHERE id = ?');
      for (const thread of [one, two]) set.run(owner, thread);
      set.run(other, others);
      db.prepare(
        `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state,
           origin, created_at, updated_at)
         VALUES (?, 'work', 'wifi', 'Oak', '[]', '[]', '{}', '{}', 1, 'ask', 'provisional', 'owner', 5, 5)`,
      ).run(item);
      let n = 0;
      for (const [i, takes] of cases.entries()) {
        db.prepare(
          `INSERT INTO vault_versions (item_id, version, envelope, fields, hint, plain, created_at)
           VALUES (?, ?, '{}', '[]', '{}', '{}', 5)`,
        ).run(item, i + 1);
        if (version > 196)
          db.prepare('UPDATE vault_versions SET source_thread = NULL WHERE version = ?').run(i + 1);
        for (const [thread, how] of takes) {
          let source = `lost_${n}`;
          if (thread !== 'lost') {
            putCard(db, ++n, thread, 'secret_form');
            source = String(all(db, 'SELECT id FROM cards ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
          }
          db.prepare(
            `INSERT INTO vault_takes (source, item_id, version, how, said, created_at)
             VALUES (?, ?, ?, ?, '', 5)`,
          ).run(source, item, i + 1, how);
        }
      }
    });
    old.close();
    const now = tempStore(t, { dir: old.dir });
    const sees = (device: string) =>
      now.store.readTx((r) => cases.map((_, i) => new Visibility(r, device).vault(item, i + 1)));
    assert.deepEqual(
      [sees(owner), sees(other)],
      [
        [true, true, false, false, false],
        [false, true, false, false, false],
      ],
    );
    now.raw((db) =>
      assert.deepEqual(
        all(db, 'SELECT source_thread FROM vault_versions ORDER BY version').map((v) => v['source_thread']),
        [one, shared, null, null, null],
      ),
    );
  });

test('migration.vault_device_gone: a reminder of before is kept, and a new reason fits beside it', (t) => {
  const old = tempStore(t, { migrations: shippedMigrations().filter((m) => m.version <= 266) });
  const kept = [null, 'vault_were_always', 'vault_new_value'];
  old.raw((db) => {
    const add = db.prepare(
      `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state, origin,
         created_at, updated_at, choice_reminder)
       VALUES (?, 'work', 'wifi', 'Oak', '[]', '[]', '{}', '{}', 1, 'ask', 'in_force', 'owner', 5, 5, ?)`,
    );
    for (const [i, why] of kept.entries()) add.run(`itm_${i}`, why);
  });
  const next = tempStore(t, { dir: old.dir });
  next.raw((db) => {
    const reminders = (): unknown[] =>
      all(db, 'SELECT choice_reminder AS why FROM vault_items ORDER BY id').map((r) => r['why']);
    assert.deepEqual(reminders(), kept);
    db.exec("UPDATE vault_items SET choice_reminder = 'vault_device_gone'");
    assert.deepEqual(new Set(reminders()), new Set(['vault_device_gone']));
    assert.throws(() => db.exec("UPDATE vault_items SET choice_reminder = 'else'"), /CHECK/);
  });
});
