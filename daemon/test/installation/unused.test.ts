import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ROUTES } from '@xinu/proto';
import { putMeta } from '../../src/backup/claim.ts';
import {
  NEVER_USED,
  forgetComing,
  isNeverUsed,
  noteUse,
  openIn,
  putOpen,
} from '../../src/installation/unused.ts';
import { type TempStore, tempStore } from '../support/temp-store.ts';

const isMarked = (s: TempStore): boolean => s.store.readTx(isNeverUsed);
const mark = (s: TempStore): void => s.store.tx((t) => putMeta(t, NEVER_USED, '1', 0));
const uses = (s: TempStore, route: string, params: Record<string, string> = {}): boolean => {
  mark(s);
  noteUse(s.store, route, params, s.clock.now());
  return !isMarked(s);
};

test('put_back.unused: a new database says that nobody has used it, and one that somebody has never does', () => {
  const sql = readFileSync(
    join(import.meta.dirname, '../../src/store/migrations/0252_never_used.sql'),
    'utf8',
  );
  for (const used of [null, 'devices', 'messages', 'accounts']) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT, created_at INTEGER)');
      for (const table of ['devices', 'messages', 'accounts']) db.exec(`CREATE TABLE ${table} (id TEXT)`);
      if (used !== null) db.exec(`INSERT INTO ${used} VALUES ('one')`);
      db.exec(sql);
      const rows = db.prepare('SELECT key FROM meta').all();
      assert.deepEqual(
        rows.map((r) => r['key']),
        used === null ? [NEVER_USED] : [],
        String(used),
      );
    } finally {
      db.close();
    }
  }
});

test('put_back.unused: the first thing that is kept takes the mark away for good, on every way in', (t) => {
  const s = tempStore(t);
  assert.ok(isMarked(s), 'a new one has it');
  // What the person sets up, writes or brings in any other way than as a message.
  for (const [route, params] of [
    ['POST /threads', {}],
    ['POST /threads/{id}/messages', { id: 'thr_1' }],
    ['POST /blobs', {}],
    ['POST /vault/save', {}],
    ['POST /policy/pending', {}],
    ['PUT /threads/{id}/model', { id: 'thr_1' }],
    ['PUT /state/{key}', { key: 'unsent:thr_1' }],
    ['POST /secrets/{name}', { name: 'mcp.house' }],
    ['POST /something/of-a-later-version', {}],
  ] as const)
    assert.ok(uses(s, route, params), route);
  for (const [route, params] of [
    ['GET /threads', {}],
    ['POST /installation/notice', {}],
    ['POST /restore/staging', {}],
    ['PUT /restore/staging/{name}', { name: 'format.json' }],
    ['POST /secrets/{name}', { name: 'backup.incoming' }],
    ['POST /secrets/{name}', { name: 'provider.anthropic' }],
    ['PUT /state/{key}', { key: 'seen:thr_1' }],
    ['POST /push/register', {}],
  ] as const)
    assert.ok(!uses(s, route, params), route);
  // Each route that writes is either named as one that keeps nothing or counts, and those are few.
  const writes = Object.keys(ROUTES).filter((r) => !/^(GET|WS) /.test(r));
  const quiet = writes.filter((r) => !uses(s, r, { name: 'mcp.house', key: 'unsent:thr_1' }));
  assert.ok(quiet.length < 40 && writes.length > 3 * quiet.length, `${quiet.length} of ${writes.length}`);
});

test('put_back.unused: a message of the person counts whatever the mark says, and a placing takes nothing more', (t) => {
  const s = tempStore(t);
  const now = s.clock.now();
  const open = { id: '0123456789abcdef', set: 'a-set', fingerprint: '0'.repeat(16), touchedAt: now };
  s.store.tx((tx) => putOpen(tx, { ...open, isPlacing: true }, now));
  assert.throws(() => noteUse(s.store, 'POST /threads', {}, now), { code: 'conflict' });
  assert.ok(isMarked(s), 'nothing was kept, so the mark stays');
  noteUse(s.store, 'POST /restore/staging/close', {}, now);

  s.store.tx((tx) => forgetComing(tx, now));
  assert.ok(!isMarked(s) && s.store.readTx(openIn) === null, 'a restored one is no new one');

  mark(s);
  const thread = s.thread();
  assert.ok(isMarked(s));
  s.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO messages (id, thread_id, role, source, blocks, origin, created_at)
         VALUES (?, ?, 'owner', 'owner', '[]', 'owner', ?)`,
      )
      .run([s.newId('msg'), thread, now]),
  );
  assert.ok(!isMarked(s));
});
