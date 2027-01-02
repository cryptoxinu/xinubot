import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { digestOf } from '../../../tools/src/released/folder.ts';
import type { SqlDriver } from '../../src/store/driver.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { migrate, shippedMigrations } from '../../src/store/migrate.ts';
import { openFolder, readBeside } from './beside.ts';
import { NOW, unpacked } from './installation.ts';
import { triesParts, triesTables } from './tries.ts';

// The migrations of f1f8e9b32. A cut at 72 would already include five of the migrations under test.
const BASE = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22],
  ...[24, 25, 27, 28, 30, 31, 32, 33, 34, 35, 36, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48],
  ...[50, 51, 53, 54, 57, 60, 61, 62, 63, 65, 67, 68, 69, 70, 71, 72],
];
const HISTORY = "SELECT key, value FROM meta WHERE key LIKE 'migration:%' ORDER BY length(key), key";

/** In before-mail the owner changed the words at revision two. In this fixture they approved them instead. */
function approvedAnswer(db: SqlDriver): JsonObject {
  const answer = db
    .prepare("SELECT id FROM records WHERE space = 'personal' AND collection = 'answers' AND rev = 2")
    .get();
  const id = answer?.['id'];
  assert.ok(typeof id === 'string');
  const approval = { status: 'approved', as_of: '2027-01-04' };
  const data = {
    ...{ topic: 'company.what_we_do', variant: 'short', kind: 'prose' },
    text: 'We build tools for small teams.',
    ...approval,
  };
  db.prepare('UPDATE records SET data = ? WHERE id = ?').run([JSON.stringify(data), id]);
  db.prepare('UPDATE record_history SET before = ?, after = ? WHERE record_id = ? AND rev = 2').run([
    JSON.stringify({ status: null, as_of: null }),
    JSON.stringify(approval),
    id,
  ]);
  return {
    id,
    data,
    history: [
      [2, 'changed'],
      [1, 'added'],
    ],
  };
}

test('kept.upgrade f1f8e9b32: a view and an approved tracker survive the update', async (t) => {
  const { folder, database } = unpacked(t, readFileSync(join(import.meta.dirname, 'before-mail.xkeep')));
  const shipped = shippedMigrations();
  const base = shipped.filter((m) => BASE.includes(m.version));
  assert.deepEqual(
    base.map((m) => m.version),
    BASE,
  );
  const old = openDatabase(database, { waitMs: 0 });
  let trackers: JsonObject;
  try {
    migrate(old, base, readBeside(folder).at);
    assert.deepEqual(
      old
        .prepare(HISTORY)
        .all()
        .map((r) => r['key']),
      BASE.map((n) => `migration:${n}`),
    );
    trackers = approvedAnswer(old);
  } finally {
    old.close();
  }

  const { w, found } = await openFolder(t, folder, { version: NOW });
  const opened = { w, found: { ...found, trackers } };
  assert.deepEqual(await triesParts(opened, { only: ['views', 'trackers'] }), []);
  // A missing wroteAt excuses only the mail checks. The original revisions still have to match.
  const wrong = { ...trackers, history: [[1, 'removed']] };
  const faults = await triesParts({ w, found: { trackers: wrong } }, { only: ['trackers'] });
  assert.match(faults[0]?.why ?? '', /nobody knows any more what has happened to it/);
  assert.deepEqual(await triesTables(t, opened), []);
  assert.deepEqual(
    w.d.rows(HISTORY).map((r) => [r['key'], r['value']]),
    shipped.map((m) => [`migration:${m.version}`, digestOf(m.sql)]),
  );
});
