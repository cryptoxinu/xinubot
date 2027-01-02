import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { NO_LABELS, tempStore } from '../support/temp-store.ts';

/** The rows of `cards` in their order, and everything that hangs on the table. */
const cardsOf = (db: DatabaseSync): unknown[] =>
  [
    'SELECT rowid, * FROM cards ORDER BY rowid',
    'PRAGMA table_xinfo(cards)',
    'PRAGMA foreign_key_list(cards)',
    "SELECT type, name, sql FROM sqlite_schema WHERE tbl_name = 'cards' AND type <> 'table' ORDER BY name",
    'PRAGMA foreign_key_check',
  ].map((sql) =>
    db
      .prepare(sql)
      .all()
      .map((r) => ({ ...r })),
  );

test('migrate.files_found: a store in use keeps every card, index and trigger, and takes a card with found files', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_files_found.sql'));
  assert.ok(mine > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const thread = old.thread();
  old.store.tx((tx) => {
    const card = { threadId: thread, createdBy: 'bot' as const, labels: NO_LABELS };
    const first = tx.putCard({ ...card, kind: 'question', body: { prompt: 'Which?', allowFreeText: true } });
    tx.putCard({ ...card, kind: 'text', body: { markdown: 'Text' }, fallback: 'Text' });
    tx.updateCard(first, { state: 'dismissed' });
  });
  const before = old.raw(cardsOf);
  const now = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  now.store.tx((tx) => tx.prepare('SELECT 1').get());
  assert.deepEqual(now.raw(cardsOf), before);
  now.reopen();
  const id = now.store.tx((tx) =>
    tx.putCard({
      ...{ threadId: thread, createdBy: 'bot', labels: NO_LABELS, kind: 'files' },
      body: {
        ...{ findId: now.newId('fpk'), request: 'a', for: 'chat' },
        candidates: [],
        more: 0,
        looked: [],
      },
    }),
  );
  assert.match(id, /^crd_/);
});
