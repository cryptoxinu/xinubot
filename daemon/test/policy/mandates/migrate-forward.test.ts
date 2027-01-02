import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { shippedMigrations } from '../../../src/store/migrate.ts';
import { mint } from '../../../src/policy/minting.ts';
import { tempStore } from '../../support/temp-store.ts';

const id = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;
const CARD_COLUMNS =
  'id, thread_id, run_id, kind, state, body, created_by, action_id, labels, resolved_by, resolved_at, created_at';

const rows = (db: DatabaseSync, sql: string): Record<string, unknown>[] =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));
/** Everything in the file: what the tables are, and every row of them. */
const whole = (db: DatabaseSync): Record<string, unknown> =>
  Object.fromEntries([
    ['schema', rows(db, 'SELECT type, name, sql FROM sqlite_schema ORDER BY name')],
    ...rows(
      db,
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' ORDER BY name",
    ).map(({ name }) => [String(name), rows(db, `SELECT * FROM "${String(name)}"`)] as const),
  ]);

test('migrate.forward: a store that is in use comes to the version of the mandates, once, and nothing signed is touched', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_mandates.sql'));
  assert.ok(mine > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const thread = old.thread();
  const body = canonicalJson({
    ...(mint({
      ...{ grantId: id('grt', 1), tool: 'mail', operation: 'send', binding: 1, bot: 'main', space: 'work' },
      ...{ subject: { kind: 'contact', account: id('acc', 1), handle: 'ana@example.com' } as const },
      ...{ epoch: 1, notAfter: 9_000_000_000_000 },
    }) as unknown as JsonObject),
  });
  old.store.tx((tx) => {
    const grant = tx.prepare(
      `INSERT INTO grants (id, tool, operation, subject, bot, space, covers_tainted, covers_disclosure, scope, run_id,
         state, max_uses, uses, issued_at, not_after, device_id, body, key_id, signature, binding, created_at)
       VALUES (?, 'mail', 'send', '{}', 'main', 'work', 0, 0, ?, ?, ?, 5, 2, 0, 9000000000000, 'd', ?, 'k', 's', 1, 0)`,
    );
    grant.run([id('grt', 1), 'standing', null, 'in_force', body]);
    grant.run([id('grt', 2), 'standing', null, 'revoked', body.replace('"nonce":""', '"nonce":"b"')]);
    grant.run([id('grt', 3), 'task', id('run', 1), 'in_force', body.replace('"nonce":""', '"nonce":"c"')]);
    const run = tx.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       VALUES (?1, ?1, ?2, 'main', 'work', 'owner', 'ask', ?3, 'succeeded', '', 'native', 0, 0, 0, 0)`,
    );
    run.run([id('run', 1), thread, 1]);
    run.run([id('run', 2), thread, 0]);
    const usage = tx.prepare(
      `INSERT INTO usage (id, run_id, step_id, attempt, reservation_id, bot, space, source, provider, model, input,
         cached_read, cache_write, output, units, request_bytes, cost_micro, estimated, created_at)
       VALUES (?, ?, 's', 1, ?, 'main', 'work', 'owner', 'p', 'm', 1, 0, 0, 1, '{}', 1, 7, 0, 5)`,
    );
    for (const n of [1, 2, 3]) usage.run([`use_${n}`, id('run', n), `rsv_${n}`]);
  });
  const open = old.store.tx((tx) => {
    const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
    const card = { threadId: thread, createdBy: 'engine' as const, labels };
    tx.putCard({ ...card, kind: 'notice', body: { code: 'x', text: 'Something', actions: ['ack'] } });
    return tx.putCard({ ...card, kind: 'grant_renewal', body: { grants: [], dueAt: 1 } });
  });
  const cards = old.raw((db) => {
    db.exec(`UPDATE cards SET created_at = created_at - rowid`);
    return rows(db, `SELECT ${CARD_COLUMNS} FROM cards ORDER BY rowid`);
  });

  const now = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  const events = now.store.readEvents({ after: 0, limit: 100 });
  const told = events.at(-1);
  assert.equal(told?.type, 'card.updated');
  const { card } = told.payload as { card: { id: string; state: string } };
  assert.deepEqual([card.id, card.state], [open, 'superseded']);
  const once = now.raw((db) => {
    const wanted = cards.map((c) => (c['id'] === open ? { ...c, state: 'superseded' } : c));
    assert.deepEqual(rows(db, `SELECT ${CARD_COLUMNS} FROM cards ORDER BY rowid`), wanted);
    assert.deepEqual(rows(db, 'SELECT id, state, state_reason, uses, body FROM grants ORDER BY id'), [
      { id: id('grt', 1), state: 'suspended', state_reason: 'no_mandate', uses: 2, body },
      ...[
        {
          id: id('grt', 2),
          state: 'revoked',
          state_reason: null,
          uses: 2,
          body: body.replace('"nonce":""', '"nonce":"b"'),
        },
        {
          id: id('grt', 3),
          state: 'in_force',
          state_reason: null,
          uses: 2,
          body: body.replace('"nonce":""', '"nonce":"c"'),
        },
      ],
    ]);
    assert.deepEqual(rows(db, 'SELECT id, attended, mandate FROM usage ORDER BY id'), [
      { id: 'use_1', attended: 'yes', mandate: null },
      { id: 'use_2', attended: 'no', mandate: null },
      { id: 'use_3', attended: 'unknown', mandate: null },
    ]);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    return whole(db);
  });

  const again = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  assert.deepEqual(again.raw(whole), once, 'opening it again changes nothing');

  const child = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  child.store.tx((tx) => {
    tx.prepare("UPDATE runs SET mandate = 'mnd_x' WHERE id = ?").run([id('run', 1)]);
    tx.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
         budget_micro, spent_micro, generation, created_at)
       VALUES (?, ?, ?, ?, 'other', 'work', 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, 0)`,
    ).run([id('run', 9), id('run', 1), id('run', 1), thread]);
    assert.equal(
      tx.prepare('SELECT mandate FROM runs WHERE id = ?').get([id('run', 9)])?.['mandate'],
      'mnd_x',
    );
  });
});

test('migrate.forward: a table that is made anew keeps its indexes and triggers, and the totals of the months their rows', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_mandates.sql'));
  const beside = (db: DatabaseSync): Map<string, unknown> =>
    new Map(
      rows(
        db,
        `SELECT name, tbl_name || ': ' || sql AS made FROM sqlite_schema
         WHERE type IN ('index', 'trigger') AND sql IS NOT NULL`,
      ).map((x) => [String(x['name']), x['made']]),
    );
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const before = old.raw((db) => {
    db.exec(
      `INSERT INTO usage_months VALUES ('2027-01', 5, 'main', 'work', 'owner', '', 'p', 'm', '', '',
         2, 10, 20, 30, 40, 50, 1, 1, 60, 0.5, 0.25, 7, 9)`,
    );
    return { beside: beside(db), months: rows(db, 'SELECT * FROM usage_months') };
  });
  assert.ok(before.beside.has('cards_by_file') && before.beside.has('views_of_card'));
  tempStore(t, { dir: old.dir }).raw((db) => {
    const after = beside(db);
    // Long work makes this one anew, so that the words of a checkpoint take no round of the conversation along (0036).
    // The other one is gone, because the owner may have two accounts at one site (0081).
    const changed = [...before.beside].filter(([name, made]) => after.get(name) !== made);
    assert.deepEqual(
      changed.map(([name]) => name),
      ['accounts_one_site', 'messages_reworded'],
    );
    assert.ok(!after.has('accounts_one_site') && after.has('accounts_of_a_site'));
    assert.match(String(after.get('messages_reworded')), /NEW\.role <> 'system'/);
    assert.deepEqual(
      rows(db, 'SELECT * FROM usage_months'),
      before.months.map((m) => ({ ...m, mandate: '', attended: 'unknown' })),
    );
  });
});
