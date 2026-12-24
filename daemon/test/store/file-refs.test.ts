import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Files, inThread } from '../../src/gateway/files.ts';
import type { SqlDriver } from '../../src/store/index.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { type TempStore, randomFrom, tempStore } from '../support/temp-store.ts';

const sha = (n: number): string => n.toString(16).padStart(64, '0');
/** The rows that the table must have, read from the messages themselves. */
const TRUTH = `SELECT DISTINCT json_extract(b.value, '$.blob') AS sha256, m.id AS message_id, m.thread_id
  FROM messages m, json_each(m.blocks) b WHERE json_extract(b.value, '$.blob') IS NOT NULL ORDER BY 1, 2`;
const HELD = 'SELECT sha256, message_id, thread_id FROM file_refs ORDER BY 1, 2';
const same = (db: DatabaseSync): number => {
  const held = db.prepare(HELD).all();
  assert.deepEqual(held, db.prepare(TRUTH).all());
  return held.length;
};
const attachment = (n: number, mediaType = 'image/png'): object => ({
  ...{ type: 'attachment', blob: sha(n), name: 'a "blob"', mediaType, size: 1, inputKind: 'attached' },
});
const text = (words: string): object => ({ type: 'text', text: words, inputKind: 'typed' });

/** Messages of every form: no file, one that only talks of a file, several, and the same one twice. */
function fill(db: DatabaseSync, threads: string[], count: number): void {
  const random = randomFrom(7);
  const put = db.prepare(
    `INSERT INTO messages (id, thread_id, role, source, blocks, origin, created_at)
     VALUES (?, ?, 'owner', 'owner', ?, 'owner', ?)`,
  );
  const forms = [
    () => [text('no file')],
    () => [text(`"blob" ${sha(1)}`)],
    () => [attachment(random(20))],
    () => [text('two'), attachment(random(20)), attachment(random(20), 'text/csv')],
    () => [attachment(3, 'image/png'), attachment(3, 'image/gif')],
  ];
  for (let i = 0; i < count; i++)
    put.run(
      `msg_${String((i * 37) % 1000).padStart(26, '0')}`,
      threads[random(threads.length)] ?? '',
      JSON.stringify(forms[random(forms.length)]?.()),
      1_700_000_000_000 + i,
    );
}

/** Asks as a device does, and keeps every query that was needed for it. */
function asked(s: TempStore, sha256: string): { held: unknown; queries: string[] } {
  const queries: string[] = [];
  const held = s.store.readTx((r) => {
    const seen: Pick<SqlDriver, 'prepare'> = {
      prepare: (sql) => {
        queries.push(sql);
        return r.prepare(sql);
      },
    };
    inThread(seen, sha256, 'thr_x');
    return new Files({ store: s.store, r: seen, deviceId: 'dev_x', now: s.clock.now() }).held(sha256);
  });
  return { held, queries };
}

test('migration.file_refs: the files of the messages that are there already are found as before', (t) => {
  const shipped = shippedMigrations();
  const mine = shipped.findIndex((m) => m.name.endsWith('_file_refs.sql'));
  const old = tempStore(t, { migrations: shipped.slice(0, mine) });
  const threads = [old.thread(), old.thread({ space: 'personal' }), old.thread({ archived: true })];
  old.raw((db) => fill(db, threads, 400));
  const now = tempStore(t, { dir: old.dir, migrations: shipped.slice(0, mine + 1) });
  now.raw((db) => {
    assert.ok(same(db) > 200);
    // The first one in a message is what it is called by.
    const types = db.prepare(
      "SELECT DISTINCT media_type AS m FROM file_refs WHERE sha256 = ? AND message_id IN (SELECT id FROM messages WHERE blocks LIKE '%image/gif%')",
    );
    assert.deepEqual(
      types.all(sha(3)).map((r) => r['m']),
      ['image/png'],
    );
  });
});

test('store.file_refs: they follow each message that is made, changed or deleted', (t) => {
  const s = tempStore(t);
  const threads = [s.thread(), s.thread()];
  s.raw((db) => {
    fill(db, threads, 200);
    const before = same(db);
    assert.ok(before > 100);
    db.prepare("UPDATE messages SET blocks = '[]' WHERE rowid % 3 = 0").run();
    const fewer = same(db);
    assert.ok(fewer < before);
    db.prepare('UPDATE messages SET blocks = ? WHERE rowid % 3 = 0').run(JSON.stringify([attachment(99)]));
    assert.ok(same(db) > fewer);
    db.prepare('DELETE FROM messages WHERE rowid % 5 = 0').run();
    same(db);
    db.prepare('DELETE FROM messages').run();
    assert.equal(same(db), 0);
  });
});

test('store.file_refs: only the store writes them', (t) => {
  const s = tempStore(t);
  assert.throws(() => s.store.tx((tx) => tx.prepare('DELETE FROM file_refs').run()), {
    code: 'invalid_argument',
  });
});

test('files.reference: a look at a file that nobody has reads no table from end to end', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const { held, queries } = asked(s, sha(1));
  assert.equal(held, null);
  assert.ok(queries.length >= 4);
  s.raw((db) => {
    fill(db, [threadId], 300);
    const scans = queries.flatMap((sql) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => String(r['detail']))
        .filter((d) => /^SCAN (?!.*VIRTUAL TABLE|p\b|\(subquery|CONSTANT)/.test(d)),
    );
    // `x` is the revisions of the views, which are few.
    assert.deepEqual(new Set(scans), new Set(['SCAN x']));
  });
});
