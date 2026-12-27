import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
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

const ruleOf = (db: DatabaseSync, table: string): string =>
  String(all(db, `SELECT sql FROM sqlite_schema WHERE name = '${table}'`)[0]?.['sql']);
/** The kinds that a table takes, as the table itself says them. */
const kindsOf = (db: DatabaseSync, table: string): string[] =>
  [...(/CHECK \(kind IN \(([^)]*)\)/.exec(ruleOf(db, table))?.[1] ?? '').matchAll(/'(\w+)'/g)].map(
    (m) => m[1] ?? '',
  );

const tableOf = (db: DatabaseSync, table: string): Record<string, unknown> => ({
  rows: all(db, `SELECT rowid, * FROM ${table} ORDER BY rowid`),
  columns: all(db, `PRAGMA table_xinfo(${table})`),
  keys: all(db, `PRAGMA foreign_key_list(${table})`),
  // Whatever a migration of any lane has put on the table, by itself.
  others: all(
    db,
    `SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = '${table}' AND type <> 'table' ORDER BY type, name`,
  ),
  rules: ruleOf(db, table)
    .replaceAll(`"${table}"`, table)
    .replace(/CHECK \(kind IN \([^)]*\)\)/, '')
    .replace(/\s+/g, ' '),
});

const protocolKinds = (): string[] => {
  const file = join(import.meta.dirname, '../../../proto/schema/cards.json');
  const { $defs } = JSON.parse(readFileSync(file, 'utf8')) as { $defs: { CardKind: { enum: string[] } } };
  return $defs.CardKind.enum;
};

test('computers.migration: cards and leases survive except for retired live_view leases', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_computer_view.sql'));
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const threads = [old.thread(), old.thread({ space: 'personal' }), old.thread({ archived: true })];
  const before = old.raw((db) => {
    const put = db.prepare(`INSERT INTO cards (${COLUMNS}) VALUES (${COLUMNS.replace(/\w+/g, '?')})`);
    const kinds = kindsOf(db, 'cards');
    assert.ok(kinds.includes('files') && kinds.includes('errand'));
    assert.ok(!kinds.includes('screen_help'));
    let n = 0;
    for (const kind of [...kinds, ...kinds])
      for (const state of ['open', 'resolved', 'dismissed']) {
        n += 1;
        const isSettled = state !== 'open';
        put.run(
          `crd_${String((n * 37) % 1000).padStart(26, '0')}`,
          threads[n % threads.length] ?? '',
          n % 3 === 0 ? null : `run_${n % 7}`,
          ...[kind, state, JSON.stringify({ n, blob: `b${n}` }), n % 2 === 0 ? 'bot' : 'engine'],
          n % 4 === 0 ? `act_${n}` : null,
          ...['{"private":false}', n % 5 === 0 ? 'In words' : null],
          ...(isSettled ? [`dev_${n}`, 1_700_000_000_000 + n] : [null, null]),
          1_600_000_000_000 - n,
        );
      }
    db.exec('DELETE FROM cards WHERE rowid % 11 = 0');
    const lease = db.prepare('INSERT INTO leases VALUES (?, ?, ?, ?, ?, ?, ?)');
    const leases = kindsOf(db, 'leases');
    assert.ok(leases.includes('live_view'));
    for (const [i, kind] of leases.entries())
      lease.run(
        `lse_${String((i * 7) % 10).padStart(26, '0')}`,
        kind,
        i % 2 ? null : 'run_1',
        `r${i}`,
        i % 2,
        i,
        i,
      );
    const found = { cards: tableOf(db, 'cards'), leases: tableOf(db, 'leases') };
    const kept = (found.leases['rows'] as { kind: string }[]).filter((r) => r.kind !== 'live_view');
    return { ...found, leases: { ...found.leases, rows: kept }, kinds, leaseKinds: leases };
  });

  tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) }).raw((db) => {
    assert.deepEqual(tableOf(db, 'cards'), before.cards);
    assert.deepEqual(tableOf(db, 'leases'), before.leases);
    assert.deepEqual(kindsOf(db, 'cards'), [...before.kinds, 'screen_help']);
    assert.deepEqual(
      kindsOf(db, 'leases'),
      before.leaseKinds.filter((k) => k !== 'live_view'),
    );
    assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
    // Unrelated objects such as watches_next survive. No object may still refer to either staging table.
    const left = all(
      db,
      "SELECT name FROM sqlite_schema WHERE instr(lower(sql), 'cards_next') OR instr(lower(sql), 'leases_next')",
    );
    assert.deepEqual(left, []);
  });
});

test('computers.kinds: a store with every migration takes a card of every kind of the protocol, and of no other', (t) => {
  const store = tempStore(t);
  const thread = store.thread();
  store.raw((db) => {
    const put = db.prepare(
      `INSERT INTO cards (id, thread_id, kind, state, body, created_by, labels, created_at)
       VALUES (?, ?, ?, 'open', '{}', 'engine', '{}', 0)`,
    );
    const kinds = protocolKinds();
    assert.ok(kinds.length > 17);
    for (const [i, kind] of kinds.entries()) put.run(`crd_${String(i).padStart(26, '0')}`, thread, kind);
    assert.deepEqual([...kindsOf(db, 'cards')].sort(), [...kinds].sort());
    assert.throws(() => put.run(`crd_${'Z'.repeat(26)}`, thread, 'something'), /CHECK/);
  });
});
