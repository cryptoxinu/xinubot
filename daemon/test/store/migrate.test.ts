import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import contract from '@xinu/proto/store.json' with { type: 'json' };
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { knowsAll, newestSchema, shippedMigrations } from '../../src/store/migrate.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';

interface Column {
  type: 'text' | 'integer' | 'json' | 'flag' | 'real' | 'blob';
  optional?: boolean;
  values?: (string | number)[];
}
interface Table {
  columns: Record<string, Column>;
  primaryKey?: string[];
  unique?: string[][];
}
const TYPES = { text: 'TEXT', json: 'TEXT', integer: 'INTEGER', flag: 'INTEGER', real: 'REAL', blob: 'BLOB' };

/** The values that a CHECK of this table allows in a column. */
function allowed(sql: string, column: string): (string | number)[] | undefined {
  const list = new RegExp(`\\b${column}"? IN \\(([^)]*)\\)`).exec(sql)?.[1];
  return list?.split(',').map((v) => {
    const value = v.trim();
    return value.startsWith("'") ? value.slice(1, -1) : Number(value);
  });
}

test('migrate.contract: the migrated database is what store.json says, column by column', (t) => {
  const s = tempStore(t);
  s.raw((db) => {
    const sqlOf = (name: string): string =>
      String(db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(name)?.['sql'] ?? '');
    const there = db
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual') ORDER BY name",
      )
      .all()
      .map((r) => String(r['name']))
      // A list of the words in an index holds nothing of its own.
      .filter((n) => !n.startsWith('sqlite_') && !sqlOf(n).includes('fts5vocab'));
    assert.deepEqual(there, [...Object.keys(contract.tables), ...Object.keys(contract.fts)].sort());

    for (const [name, table] of Object.entries(contract.tables) as [string, Table][]) {
      const sql = sqlOf(name);
      assert.match(sql, /STRICT$/, name);
      const columns = db.prepare(`PRAGMA table_xinfo(${name})`).all();
      const shape = columns.map((c) => [
        c['name'],
        { type: c['type'], optional: c['notnull'] === 0 && !(c['pk'] === 1 && c['type'] === 'INTEGER') },
      ]);
      assert.deepEqual(
        Object.fromEntries(shape),
        Object.fromEntries(
          Object.entries(table.columns).map(([c, d]) => [
            c,
            { type: TYPES[d.type], optional: d.optional === true },
          ]),
        ),
        name,
      );
      for (const [c, d] of Object.entries(table.columns)) {
        const values = d.type === 'flag' ? [0, 1] : d.values;
        assert.deepEqual(allowed(sql, c)?.sort(), values && [...values].sort(), `${name}.${c}`);
        if (d.type === 'json') assert.ok(sql.includes(`json_valid(${c})`), `${name}.${c}`);
      }
      const key = columns
        .filter((c) => Number(c['pk']) > 0)
        .sort((a, b) => Number(a['pk']) - Number(b['pk']));
      if (table.primaryKey !== undefined)
        assert.deepEqual(
          key.map((c) => c['name']),
          table.primaryKey,
          name,
        );
      const unique = db
        .prepare('SELECT name FROM pragma_index_list(?) WHERE "unique" = 1')
        .all(name)
        .map((i) =>
          db
            .prepare('SELECT name FROM pragma_index_info(?)')
            .all(i['name'] ?? '')
            .map((c) => c['name']),
        );
      for (const u of table.unique ?? []) {
        assert.ok(
          unique.some((x) => JSON.stringify(x) === JSON.stringify(u)),
          `${name} ${u.join()}`,
        );
      }
    }
    for (const [name, { columns }] of Object.entries(contract.fts)) {
      // The words of a message lie inside its blocks.
      const words = name === 'messages_fts' ? ['text'] : columns;
      const own = db
        .prepare(`PRAGMA table_info(${name})`)
        .all()
        .map((c) => String(c['name']));
      assert.deepEqual(
        own.filter((c) => c !== 'id'),
        words,
        name,
      );
      assert.match(sqlOf(name), /tokenize = 'porter unicode61 remove_diacritics 2'/);
      const secure = db.prepare(`SELECT v FROM ${name}_config WHERE k = 'secure-delete'`).get();
      assert.equal(secure?.['v'], 1, name);
    }
  });
});

test('migrate.constraints: the database itself refuses what no code may store', (t) => {
  const s = tempStore(t);
  s.raw((db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    const key = db.prepare(
      "INSERT INTO approval_keys (key_id, device_id, pub, state, created_at) VALUES (?, 'd1', 'p', ?, 1)",
    );
    key.run('k1', 'active');
    assert.throws(() => key.run('k2', 'active'), /UNIQUE/);
    key.run('k2', 'pending');
    assert.throws(() => db.exec("DELETE FROM approval_keys WHERE key_id = 'k2'"), /never deleted/);

    const account = db.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, identity_key, binding, generation, rev, config, created_at)
       VALUES (?, 'work', 'mail', 'Mail', 'ok', 0, ?, 1, 1, 1, '{}', 1)`,
    );
    account.run(`acc_${'A'.repeat(26)}`, 'one');
    assert.throws(() => account.run(`acc_${'B'.repeat(26)}`, 'one'), /UNIQUE/);
    account.run(`acc_${'B'.repeat(26)}`, null);
    account.run(`acc_${'C'.repeat(26)}`, null);

    const page = db.prepare(
      `INSERT INTO wiki_pages (id, space, kind, anchor, title_key, title, aliases, rev, state, labels, created_at)
       VALUES (?, ?, ?, ?, 'k', 'a title', '[]', 0, 'live', '{}', 1)`,
    );
    page.run(`wkp_${'A'.repeat(26)}`, 'work', 'project', null);
    assert.throws(() => page.run(`wkp_${'B'.repeat(26)}`, 'work', 'project', null), /UNIQUE/);
    page.run(`wkp_${'B'.repeat(26)}`, 'home', 'project', null);
    page.run(`wkp_${'C'.repeat(26)}`, 'work', 'person', 'ent_1');
    page.run(`wkp_${'D'.repeat(26)}`, 'work', 'person', 'ent_2');
    assert.throws(() => page.run(`wkp_${'E'.repeat(26)}`, 'work', 'person', 'ent_2'), /UNIQUE/);

    const price = db.prepare(
      `INSERT INTO prices (provider, model, version, source, input_micro_per_m, unit_prices, tiers, valid_from, created_at)
       VALUES ('p', 'm', ?, ?, ?, ?, ?, 1, 1)`,
    );
    price.run(1, 'catalogue', 5, '{"search":10}', null);
    for (const [input, units, tiers] of [
      [0, null, null],
      [5, '{"search":0}', null],
      [5, null, '[{"above":0,"input_micro_per_m":0}]'],
    ] as const) {
      assert.throws(() => price.run(2, 'catalogue', input, units, tiers), /CHECK|zero|price/i);
    }
    price.run(2, 'owner', 0, null, null);
    assert.throws(() => db.exec('UPDATE prices SET input_micro_per_m = 1'), /new version/);
  });
});

test('migrate.row_ids: a row that stays as it is cannot be moved by its hidden number either', (t) => {
  tempStore(t).raw((db) => {
    db.exec(`
      INSERT INTO events (seq, type, payload, at, created_at) VALUES (1001, 't', '{}', 1, 1);
      INSERT INTO audit_log (n, prev_hash, hash, kind, body, salt, body_digest, at, created_at)
        VALUES (1, 'a', 'b', 'k', '{}', 's', 'd', 1, 1);
      INSERT INTO prices (provider, model, version, source, input_micro_per_m, valid_from, created_at)
        VALUES ('p', 'm', 1, 'catalogue', 5, 1, 1)`);
    for (const [table, words] of [
      ['prices', /new version/],
      ['events', /append-only/],
      ['audit_log', /append-only/],
    ] as const)
      for (const id of ['rowid', 'oid', '_rowid_'])
        assert.throws(() => db.exec(`UPDATE ${table} SET ${id} = ${id} + 7`), words, `${table} ${id}`);
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('prices');
    for (const c of columns.map((x) => String(x['name'])))
      if (c === 'checked_at') db.exec('UPDATE prices SET checked_at = 9');
      else assert.throws(() => db.exec(`UPDATE prices SET ${c} = ${c}`), /new version/, c);
    // What may be taken out of the two logs still can be.
    db.exec("UPDATE events SET payload = '[]'; UPDATE audit_log SET body = '{\"purged\":\"p\"}', salt = ''");
  });
});

test('migrate.written_to: an address that the owner had approved a send to stays known, unless the account is another since', (t) => {
  const all = shippedMigrations();
  const at = all.findIndex((m) => m.name.endsWith('_written_to.sql'));
  assert.ok(at > 0);
  const s = tempStore(t, { migrations: all.slice(0, at) });
  const [account, anew] = [`acc_${'A'.repeat(26)}`, `acc_${'B'.repeat(26)}`];
  s.raw((db) => {
    const connect = db.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, identity_key, binding, generation, rev, config, created_at)
       VALUES (?1, 'work', 'mail', 'Mail', 'ok', 0, ?1, ?2, 1, 1, '{}', 1)`,
    );
    const wrote = db.prepare(
      `INSERT INTO contacts_sent (account_id, handle, first_confirmed_at, last_confirmed_at, count, created_at)
       VALUES (?, 'sam@known.example', 5, 9, 2, 5)`,
    );
    for (const [id, binding] of [
      [account, 1],
      [anew, 3],
    ] as const) {
      connect.run(id, binding);
      wrote.run(id);
    }
  });
  s.close();
  tempStore(t, { dir: s.dir }).raw((db) => {
    const [row = {}, ...more] = db.prepare('SELECT * FROM contacts_sent').all();
    const { binding, owner_send_at, sent_import_at, bot_send_at, count } = row;
    assert.deepEqual(
      [row['account_id'], more],
      [account, []],
      'nobody can say at which mailbox the other was',
    );
    assert.deepEqual([binding, owner_send_at, sent_import_at, bot_send_at, count], [1, 5, null, null, 2]);
  });
});

test('migrate.made_anew: a table that a later migration makes anew keeps every index and trigger that it had', (t) => {
  const shipped = shippedMigrations();
  const made = (n: number): Set<string> =>
    tempStore(t, { migrations: shipped.slice(0, n) }).raw(
      (db) =>
        new Set(
          db
            .prepare("SELECT type || ' ' || name AS x FROM sqlite_schema WHERE type IN ('index', 'trigger')")
            .all()
            .map((r) => String(r['x'])),
        ),
    );
  for (const [n, m] of shipped.entries()) {
    if (n === 0 || !/ALTER TABLE \w+ RENAME TO/.test(m.sql)) continue;
    const [before, after] = [made(n), made(n + 1)];
    assert.deepEqual(
      [...before].filter((x) => !after.has(x)),
      [],
      m.name,
    );
  }
});

test('migrate.sheets_online: a tracker that followed a file in a folder follows it still', (t) => {
  const shipped = shippedMigrations();
  const at = shipped.findIndex((m) => m.name.endsWith('_online_sheet_links.sql'));
  const s = tempStore(t, { migrations: shipped.slice(0, at) });
  const row = {
    ...{ space: 'work', collection: 'pipeline', state: 'held', why: 'shape', next: 'step' },
    ...{ folder_id: 'fld_1', rel_path: 'lists/pipeline.csv', place: '{"sheet":"Sheet1"}' },
    ...{ columns: '{"Firm":"firm"}', fills: '["crd_1"]', seen: '10:20', tag: 'a tag', last: null },
    ...{ thread_id: 'thr_1', card_id: 'crd_2', asked_by: 'run_1', created_at: 5 },
  };
  const names = Object.keys(row);
  s.raw((db) =>
    db
      .prepare(`INSERT INTO sheet_links (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...Object.values(row)),
  );
  tempStore(t, { dir: s.dir, migrations: shipped }).raw((db) => {
    const all = db.prepare('SELECT * FROM sheet_links').all();
    assert.deepEqual(
      all.map((r) => ({ ...r })),
      [{ ...row, account_id: null, file_id: null, agreed: null, goes: 'in', wrote: null }],
    );
    // It is in one place, and never in none or in two.
    for (const wrong of ['folder_id = NULL', "account_id = 'acc_1', file_id = 'f'", "file_id = 'f'"])
      assert.throws(() => db.exec(`UPDATE sheet_links SET ${wrong}`), /CHECK/, wrong);
    db.exec("UPDATE sheet_links SET folder_id = NULL, account_id = 'acc_1', file_id = 'f'");
  });
});

test('migrate.drafts_know_more: a filled database keeps its drafts, and what is new begins empty', (t) => {
  const shipped = shippedMigrations();
  const at = shipped.findIndex((m) => m.name.endsWith('_drafts_know_more.sql'));
  assert.ok(at > 0);
  // A later one makes `drafts` anew with what this one brings, so none of them has run yet.
  const s = tempStore(t, { migrations: shipped.slice(0, at) });
  const thread = s.thread();
  s.close();
  const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;
  const states = ['open', 'prepared', 'sent'];
  const rows = (db: DatabaseSync, table: string): Record<string, unknown>[] =>
    db
      .prepare(`SELECT * FROM ${table} ORDER BY id`)
      .all()
      .map((r) => ({ ...r }));
  /** Fills each column of a table by what it may hold, so that one that is added later is filled too. */
  const fill = (db: DatabaseSync, table: string, n: number, given: Record<string, string | number>): void => {
    const sql = String(db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(table)?.['sql']);
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    const values = columns.map((c): string | number => {
      const name = String(c['name']);
      const [first] = allowed(sql, name) ?? [];
      return (
        given[name] ??
        first ??
        (sql.includes(`json_valid(${name})`) ? '{}' : c['type'] === 'TEXT' ? `${name} ${n}` : n)
      );
    });
    db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(', ')})`).run(...values);
  };
  const before = s.raw((db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    for (const [i, state] of states.entries()) {
      fill(db, 'drafts', i, { id: id('drf', i), state, account_id: id('acc', 1), thread_id: thread });
      // Two corrections of one draft, and one of another.
      fill(db, 'style_events', i, { id: id('sty', i), draft_id: id('drf', Math.floor(i / 2)) });
    }
    return { drafts: rows(db, 'drafts'), style_events: rows(db, 'style_events') };
  });
  assert.equal(before.drafts.length, 3);
  const now = tempStore(t, { dir: s.dir });
  now.raw((db) => {
    const index = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'drafts_by_act'");
    assert.ok(index.get());
    assert.deepEqual(
      rows(db, 'drafts'),
      before.drafts.map((r) => ({ ...r, step_id: null, context: '{}' })),
    );
    assert.deepEqual(
      rows(db, 'style_events'),
      before.style_events.map((r) => ({ ...r, recipients: '[]' })),
    );
    assert.deepEqual(
      db
        .prepare('PRAGMA integrity_check')
        .all()
        .map((r) => r['integrity_check']),
      ['ok'],
    );
    // Several drafts from before have no step, and one from now on is alone with its own.
    const step = db.prepare('UPDATE drafts SET step_id = ? WHERE id = ?');
    step.run('stp', id('drf', 0));
    assert.throws(() => step.run('stp', id('drf', 1)), /UNIQUE/);
    // A purge ends a draft from before too.
    db.exec("UPDATE drafts SET text_blob = 'purged:x'");
    assert.deepEqual(
      rows(db, 'drafts').map((r) => r['state']),
      ['discarded', 'discarded', 'sent'],
    );
  });
  now.reopen();
});

test('migrate.numbers: what the owner said before has its number in the order in which it was written', (t) => {
  const shipped = shippedMigrations();
  const s = tempStore(t, {
    // Both draft repairs read the signature boundary added by 0068.
    migrations: shipped.filter((m) => ![68, 196, 201].includes(m.version)),
  });
  const thread = s.thread();
  s.close();
  const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;
  s.raw((db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    const last = Number(db.prepare('SELECT max(seq) AS n FROM events').get()?.['n']);
    /** What was written down, one event after the other. The clock was put back before the third. */
    const event = (n: number, at: number, type: string, payload: object): void =>
      void db
        .prepare(
          'INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)',
        )
        .run(last + n, thread, 100 + n, type, JSON.stringify(payload), at);
    const answer = (n: number, at: number): void =>
      void db
        .prepare(
          `INSERT INTO approvals (id, action_id, decision, device_id, expires_at, created_at)
           VALUES (?, ?, 'deny', 'dev', 0, ?)`,
        )
        .run(id('apr', n), id('act', n), at);
    db.prepare(
      `INSERT INTO messages (id, thread_id, role, blocks, source, origin, created_at)
       VALUES (?, ?, 'owner', '[]', 'owner', 'owner', 9000)`,
    ).run(id('msg', 1), thread);
    answer(9, 8000);
    event(1, 8000, 'action.state', { actionId: id('act', 9), state: 'refused' });
    event(2, 9000, 'message.created', { message: { id: id('msg', 1), role: 'owner' } });
    answer(1, 5000);
    event(3, 5000, 'action.state', { actionId: id('act', 1), state: 'refused' });
    // Of this one no event is known, so it stands behind the one before it.
    answer(2, 5001);
    db.exec(
      `INSERT INTO kept_back (space, bot, thread_id, created_at) VALUES ('work', 'research', '', 9000)`,
    );
  });
  const now = tempStore(t, { dir: s.dir });
  now.raw((db) => {
    const seq = (sql: string): number[] =>
      db
        .prepare(sql)
        .all()
        .map((r) => Number(r['seq']));
    const [first = 0, second = 0, third = 0] = seq('SELECT seq FROM approvals ORDER BY rowid');
    const [kept = 0] = seq('SELECT seq FROM kept_back');
    assert.ok(first < kept, 'the yes before the word');
    assert.ok(second > first && third >= second, `${first}, ${second}, ${third}`);
  });
});

test('migrate.tampered_or_newer: a changed migration or a newer database stops the start and changes nothing', (t) => {
  const s = tempStore(t);
  s.close();
  const before = readFileSync(s.dir.database);
  const shipped = shippedMigrations();
  const changed = shipped.map((m, i) => (i === 1 ? { ...m, sql: `${m.sql}\n-- one more line` } : m));
  const open = (migrations: typeof shipped) => () => tempStore(t, { dir: s.dir, migrations });
  assert.throws(
    open(changed),
    (e: Error) => codeIs('conflict')(e) && e.message.includes(changed[1]?.name ?? '-'),
  );
  assert.throws(open(shipped.slice(0, -1)), codeIs('conflict'));
  assert.ok(readFileSync(s.dir.database).equals(before));

  const highest = Math.max(...shipped.map((m) => m.version));
  const next = (sql: string) => [...shipped, { version: highest + 1, name: 'next.sql', sql }];
  // The table is made, and the statement behind it fails.
  const half = next('CREATE TABLE extra (a TEXT) STRICT; SELECT * FROM missing');
  assert.throws(open(half), /no such table: missing/);
  s.raw((db) => {
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'extra'").get(), undefined);
    const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.['value'];
    assert.equal(version, String(highest));
  });
  s.reopen();
  s.close();
  open(next('CREATE TABLE extra (a TEXT) STRICT'))();
});

test('migrate.any_order: a migration with a lower number still runs when its lane comes later', (t) => {
  const s = tempStore(t);
  s.close();
  const shipped = shippedMigrations();
  const highest = Math.max(...shipped.map((m) => m.version));
  const one = (n: number): (typeof shipped)[number] => ({
    ...{ version: highest + n, name: `lane-${n}.sql`, sql: `CREATE TABLE lane_${n} (a TEXT) STRICT` },
  });
  const open = (...more: number[]) =>
    tempStore(t, { dir: s.dir, migrations: [...shipped, ...more.map(one)] });
  open(3).close();
  open(1, 2, 3).close();
  const again = open(1, 2, 3);
  again.raw((db) => {
    const names = db.prepare(
      "SELECT name FROM sqlite_schema WHERE name LIKE 'lane\\_%' ESCAPE '\\' ORDER BY 1",
    );
    assert.deepEqual(
      names.all().map((r) => r['name']),
      ['lane_1', 'lane_2', 'lane_3'],
    );
    const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    assert.equal(version?.['value'], String(highest + 3));
  });
  assert.throws(() => open(1, 2), codeIs('conflict'));
  // The highest number is the same, and still the database is newer than this program.
  const db = openDatabase(s.dir.database, { waitMs: 1000, readOnly: true });
  t.after(() => db.close());
  assert.equal(knowsAll(db, [...shipped, one(1), one(2), one(3)]), true);
  assert.equal(knowsAll(db, [...shipped, one(1), one(3)]), false);
  assert.equal(newestSchema(), highest);
});

test('migrate: a file of another program or a damaged one is refused', (t) => {
  const other = tempStore(t);
  other.close();
  writeFileSync(other.dir.database, '');
  const db = new DatabaseSync(other.dir.database);
  db.exec('CREATE TABLE theirs (a)');
  db.close();
  assert.throws(() => other.reopen(), codeIs('conflict'));
  writeFileSync(other.dir.database, 'not a database at all, but long enough to be read as one'.repeat(20));
  assert.throws(() => other.reopen(), codeIs('tool_failed'));
});

test('migrate.trackers: 0076 recovers only a unique sender in the same space and account', (t) => {
  const migrations = shippedMigrations().filter((m) => m.version <= 76);
  const old = tempStore(t, { migrations });
  old.raw((db) => {
    assert.equal(
      db.prepare("SELECT value FROM meta WHERE key = 'migration:76'").get()?.['value'],
      '5b9d56cebe1c5ee8e5ea9ee473a3c3ebc941266e104a13645b7ae06dae8b1d0c',
    );
    db.exec(`
      INSERT INTO extracted_items (space, extractor, ref, kind, content, account_id, at, state, created_at)
      VALUES ('work','pipeline','known','mail','','a',1,'open',1),
             ('work','pipeline','other','mail','','a',1,'open',1),
             ('work','pipeline','ambiguous','mail','','a',1,'open',1),
             ('work','pipeline','meeting','event','','a',1,'open',1),
             ('work','pipeline','read','mail','digest','a',1,'done',1);
      INSERT INTO contact_times (space, address, kind, account_id, ref, at, created_at)
      VALUES ('work','one@example.org','mail','a','known',1,1),
             ('home','two@example.org','mail','a','known',1,1),
             ('home','three@example.org','mail','a','other',1,1),
             ('work','four@example.org','mail','b','other',1,1),
             ('work','six@example.org','mail','a','ambiguous',1,1),
             ('work','seven@example.org','mail','a','ambiguous',1,1),
             ('work','five@example.org','event','a','meeting',1,1);
    `);
  });
  old.close();
  const next = tempStore(t, { dir: old.dir });
  next.raw((db) => {
    const rows = db.prepare('SELECT state, content, pending_handles FROM extracted_items ORDER BY n').all();
    assert.deepEqual(
      rows.map((r) => [r['state'], r['content'], r['pending_handles']]),
      [
        ['open', '', '["one@example.org"]'],
        ['failed', '', '[]'],
        ['failed', '', '[]'],
        ['failed', '', '[]'],
        ['done', 'digest', '[]'],
      ],
    );
  });
});
