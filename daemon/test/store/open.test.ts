import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  rmdirSync,
} from 'node:fs';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { openDataDir, withExtraEntries } from '../../src/store/datadir.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import type { NewEvent } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { fakeStart } from '../support/fake-start.ts';
import { codeIs, tempRoot, tempStore, typed } from '../support/temp-store.ts';

const paused: NewEvent = { type: 'system.paused', payload: { by: 'owner' } };

test('store.full_at_start: a start on a full disk says so, and any other trouble keeps its own name', (t) => {
  const dir = openDataDir(tempRoot(t));
  takeWriterLock(dir, () => 0).release();
  const first = takeWriterLock(dir);
  assert.throws(() => takeWriterLock(dir, () => 0), codeIs('conflict'));
  first.release();
  writeFileSync(dir.lock, 'this is no database, and it is long enough to be read as one. '.repeat(20));
  assert.throws(() => takeWriterLock(dir, () => 0), codeIs('disk_low'));
  // What a full volume of APFS says that it has free, measured with macOS 27.0. Nobody gets any of it.
  assert.throws(() => takeWriterLock(dir, () => 33_600_000), codeIs('disk_low'));
  assert.throws(() => takeWriterLock(dir, () => 1024 ** 3), codeIs('tool_failed'));
});

test('store.pragmas: every setting is read back, and one that did not take stops the start', (t) => {
  const s = tempStore(t);
  assert.equal(s.store.head().epoch, 1);
  s.close();
  assert.equal(statSync(s.dir.database).mode & 0o777, 0o600);
  // Under WAL the default is FULL as well, so this driver lowers the setting and then ignores it.
  const deaf: typeof openDatabase = (path, o) => {
    const db = openDatabase(path, o);
    db.exec('PRAGMA synchronous = NORMAL');
    return { ...db, exec: (sql) => (sql.includes('synchronous') ? undefined : db.exec(sql)) };
  };
  assert.throws(() => tempStore(t, { dir: s.dir, openDriver: deaf }), /setting synchronous/);
  s.reopen();
});

test('store.pragmas: a commit waits until the disk really has it (R-623)', (t) => {
  let db: ReturnType<typeof openDatabase> | undefined;
  tempStore(t, { openDriver: (...a) => (db = openDatabase(...a)) });
  assert.deepEqual({ ...db?.prepare('PRAGMA fullfsync').get() }, { fullfsync: 1 });
  assert.deepEqual({ ...db?.prepare('PRAGMA synchronous').get() }, { synchronous: 2 });
});

test('store.pragmas: no extension loads, and a module cannot leave its transaction or reach the store tables', (t) => {
  const s = tempStore(t);
  const asModule = (sql: string) => () => s.store.tx((tx) => tx.prepare(sql).all());
  for (const sql of [
    "SELECT load_extension('x')",
    'COMMIT',
    'PRAGMA foreign_keys = OFF',
    "ATTACH 'other.db' AS other",
    'DROP TABLE threads',
    'CREATE TABLE x (y)',
    'SELECT * FROM owner_state',
    "INSERT INTO events (seq, type, payload, at, created_at) VALUES (9, 'x', '{}', 1, 1)",
    "UPDATE messages SET blocks = '[]'",
    "INSERT INTO messages_fts (rowid, id, text) VALUES (1, 'a', 'b')",
    "UPDATE cards SET body = '{}'",
  ]) {
    assert.throws(asModule(sql), sql);
  }
  asModule('UPDATE messages SET run_id = NULL')();
  assert.throws(
    () => s.store.readTx((r) => r.prepare('UPDATE runs SET bot = 1')),
    codeIs('invalid_argument'),
  );
});

test('store: work in a transaction is synchronous, not nested, and over when it ends', async (t) => {
  const s = tempStore(t);
  assert.throws(() => s.store.tx(() => s.store.tx(() => 1)), codeIs('conflict'));
  let late: Promise<unknown> | undefined;
  assert.throws(
    () =>
      s.store.tx((tx) => {
        late = (async () => {
          await Promise.resolve();
          tx.append(paused);
        })();
        return late;
      }),
    /synchronous/,
  );
  await assert.rejects(late ?? Promise.resolve(), codeIs('conflict'));
  const kept = s.store.tx((tx) => tx.prepare('SELECT 1'));
  assert.throws(() => kept.get(), codeIs('conflict'));
  assert.equal(s.store.head().seq, 0);
});

test('store: a full disk rolls back, says so, and leaves the store usable', (t) => {
  let limit: (pages: number) => void = () => undefined;
  const s = tempStore(t, {
    openDriver: (path, o) => {
      const db = openDatabase(path, o);
      limit = (pages) => db.exec(`PRAGMA max_page_count = ${pages}`);
      return db;
    },
  });
  const threadId = s.thread();
  const send = (text: string) =>
    s.store.tx((tx) =>
      tx.putMessage({ threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: typed(text) }),
    );
  send('small');
  const before = s.store.head().seq;
  limit(1);
  assert.throws(() => {
    s.store.tx((tx) => {
      try {
        tx.putMessage({
          threadId,
          role: 'bot',
          source: 'bot',
          origin: 'agent',
          blocks: typed('x'.repeat(90_000)),
        });
      } catch {
        // A module that swallows the error must not store anything more.
      }
      tx.append(paused);
    });
  });
  assert.throws(() => send('y'.repeat(90_000)), codeIs('disk_low'));
  assert.equal(s.store.head().seq, before);
  limit(1_000_000);
  send('again');
  assert.ok(s.store.head().seq > before);
});

test('store: a disk that gets full while a trigger writes ends the whole transaction', (t) => {
  const dir = tempRoot(t);
  mkdirSync(dir);
  const db = openDatabase(join(dir, 'full.db'), { waitMs: 0 });
  t.after(() => db.close());
  // SQLite undoes only the one statement here, and leaves the transaction open.
  db.exec(`CREATE TABLE said (text TEXT NOT NULL) STRICT; CREATE TABLE mirror (text TEXT NOT NULL) STRICT;
    CREATE TRIGGER said_mirror AFTER INSERT ON said BEGIN INSERT INTO mirror VALUES (NEW.text); END;
    PRAGMA max_page_count = 30`);
  const put = db.prepare('INSERT INTO said VALUES (?)');
  const count = (): unknown => db.prepare('SELECT count(*) AS n FROM said').get()?.['n'];
  assert.throws(
    () =>
      db.transaction(() => {
        put.run(['before']);
        assert.throws(() => put.run(['x'.repeat(90_000)]), codeIs('disk_low'));
        // Whoever swallows the error stores nothing more, neither in this transaction nor beside it.
        assert.throws(() => put.run(['after']), codeIs('tool_failed'));
      }),
    /no transaction is active/,
  );
  assert.equal(count(), 0);
  db.transaction(() => put.run(['small']));
  assert.equal(count(), 1);
});

test('store: a damaged database after an unclean stop is refused at every start, and nothing is changed', (t) => {
  const s = tempStore(t);
  s.store.tx((tx) => {
    for (let i = 0; i < 5_000; i++) tx.append(paused);
  });
  s.reopen();
  s.store.tx((tx) => tx.append(paused));
  // What a kill at this moment would leave.
  const wal = `${s.dir.database}-wal`;
  const [data, log] = [readFileSync(s.dir.database), readFileSync(wal)];
  assert.ok(log.length > 0);
  s.close();
  // The page of an index or a table in the middle of the file.
  data.fill(0xff, 4096 * 60, 4096 * 61);
  writeFileSync(s.dir.database, data);
  writeFileSync(wal, log, { mode: 0o600 });
  for (let i = 0; i < 2; i++) {
    assert.throws(
      () => tempStore(t, { dir: s.dir }),
      (e: Error) => codeIs('tool_failed')(e) && e.message.includes('damaged'),
      `start ${i + 1}`,
    );
    assert.ok(readFileSync(s.dir.database).equals(data) && readFileSync(wal).equals(log), `start ${i + 1}`);
  }
});

test('store.snapshot_into: a copy made during writes opens and is whole', async (t) => {
  const s = tempStore(t);
  s.store.tx((tx) => {
    for (let i = 0; i < 20_000; i++) tx.append(paused);
  });
  const path = join(s.dir.root, 'backup', 'copy.db');
  const copying = s.store.snapshotInto(path);
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    s.store.tx((tx) => tx.append(paused));
  }
  await copying;
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const copy = new DatabaseSync(path);
  t.after(() => copy.close());
  assert.equal(copy.prepare('PRAGMA integrity_check').get()?.['integrity_check'], 'ok');
  const { n, top } = copy.prepare('SELECT count(*) AS n, max(seq) AS top FROM events').get() ?? {};
  assert.ok(n === top && Number(n) >= 20_000);
  await assert.rejects(s.store.snapshotInto(path), codeIs('invalid_argument'));
});

test('store.snapshot_into: an epoch of 1.8 billion, which only rises and only with a pause', (t) => {
  const s = tempStore(t);
  assert.equal(s.store.bumpEpoch('restore', 1_800_000_000), 1_800_000_000);
  assert.equal(s.store.bumpEpoch('restore', 5), 1_800_000_001);
  s.reopen();
  assert.equal(s.store.head().epoch, 1_800_000_001);
  assert.equal(
    s.store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get())?.['value'],
    '1',
  );
  const change = (sql: string) => () => s.store.tx((tx) => tx.prepare(sql).run());
  assert.throws(change("UPDATE meta SET value = '7' WHERE key = 'epoch'"), /only rises/);
  assert.throws(change("UPDATE meta SET value = '7' WHERE key = 'digest_key'"), /fixed/);
  assert.throws(change("DELETE FROM meta WHERE key = 'digest_key'"), /never deleted/);
  change("UPDATE meta SET value = '0' WHERE key = 'paused'")();
});

test('store.thread_space_fixed: the space of a thread never changes', (t) => {
  const s = tempStore(t);
  const id = s.thread({ space: 'work' });
  const set = (space: string): void =>
    void s.store.tx((tx) => tx.prepare('UPDATE threads SET space = ? WHERE id = ?').run([space, id]));
  assert.throws(() => set('personal'), /space of a thread is fixed/);
  set('work');
});

test('datadir.modes: folders and files are private, and each wrong one is refused by name and left alone', (t) => {
  const root = tempRoot(t);
  const dir = openDataDir(root);
  assert.equal(statSync(dir.blobs).mode & 0o777, 0o700);
  const refused = (name: string, make: () => void, undo: () => void): void => {
    make();
    assert.throws(
      () => openDataDir(root),
      (e: Error) => codeIs('permission_missing')(e) && e.message.includes(join(root, name)),
      name,
    );
    undo();
    openDataDir(root);
  };
  refused(
    'blobs',
    () => chmodSync(join(root, 'blobs'), 0o755),
    () => chmodSync(join(root, 'blobs'), 0o700),
  );
  refused(
    'xinu.db',
    () => writeFileSync(join(root, 'xinu.db'), '', { mode: 0o644 }),
    () => rmSync(join(root, 'xinu.db')),
  );
  refused(
    'home',
    () => {
      rmSync(join(root, 'home'), { recursive: true });
      symlinkSync(join(root, 'vm'), join(root, 'home'));
    },
    () => {
      rmSync(join(root, 'home'));
      mkdirSync(join(root, 'home'), { mode: 0o700 });
    },
  );
  refused(
    'run/writer.lock',
    () => {
      writeFileSync(join(root, 'real'), '', { mode: 0o600 });
      symlinkSync(join(root, 'real'), join(root, 'run/writer.lock'));
    },
    () => {
      rmSync(join(root, 'run/writer.lock'));
      rmSync(join(root, 'real'));
    },
  );
  refused(
    'logs/runs',
    () => mkdirSync(join(root, 'logs', 'runs'), { mode: 0o000 }),
    () => rmdirSync(join(root, 'logs', 'runs')),
  );
  const nested = join(root, 'blobs', 'deep', 'nested');
  mkdirSync(join(root, 'blobs', 'deep'), { mode: 0o700 });
  mkdirSync(nested, { mode: 0o700 });
  for (const name of ['blobs/a', 'blobs/deep/nested/b', 'logs/egress.jsonl', 'ledger/c', 'run/d']) {
    writeFileSync(join(root, name), 'x', { mode: 0o600 });
    refused(
      name,
      () => chmodSync(join(root, name), 0o644),
      () => chmodSync(join(root, name), 0o600),
    );
    assert.equal(statSync(join(root, name)).mode & 0o777, 0o600);
  }
  refused(
    'blobs/deep/nested',
    () => chmodSync(nested, 0o755),
    () => chmodSync(nested, 0o700),
  );
  // What programs write that the daemon starts has the modes they choose.
  mkdirSync(join(root, 'workspaces', 'run_1'), { mode: 0o755 });
  writeFileSync(join(root, 'workspaces', 'run_1', 'out.txt'), 'x', { mode: 0o644 });
  openDataDir(root);
  if (process.platform === 'darwin') {
    refused(
      'blobs/deep/nested/b',
      () => void execFileSync('/bin/chmod', ['+a', 'everyone allow read', join(nested, 'b')]),
      () => void execFileSync('/bin/chmod', ['-N', join(nested, 'b')]),
    );
    refused(
      'logs',
      () => void execFileSync('/bin/chmod', ['+a', 'everyone allow list', join(root, 'logs')]),
      () => void execFileSync('/bin/chmod', ['-N', join(root, 'logs')]),
    );
  }
});

for (const rows of [0, 100_000]) {
  test(`store.startup: ready within half a second with ${rows} events`, async (t) => {
    const s = tempStore(t);
    if (rows > 0) {
      s.raw((db) =>
        db.exec(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows})
          INSERT INTO events (seq, type, payload, at, created_at)
          SELECT i, 'system.paused', '{"by":"a device with a name of usual length"}', i, i FROM n`),
      );
    } else {
      s.close();
    }
    const began = performance.now();
    const f = fakeStart(t, { dir: s.dir });
    await f.start([]);
    assert.ok(f.serving);
    const took = performance.now() - began;
    assert.equal(f.host?.store.head().seq, rows);
    t.diagnostic(`${Math.round(took)} ms`);
    assert.ok(took < 500, `${took} ms`);
  });
}

void test('a program that the daemon starts to look at its folder keeps to the folders it was given', (t) => {
  const given = { HOME: '/data/runtimes/home', TMPDIR: '/data/tmp/', XDG_CACHE_HOME: '/data/runtimes/cache' };
  const before = Object.keys(given).map((k) => [k, process.env[k]] as const);
  const root = tempRoot(t);
  const real = childProcess.spawnSync;
  const seen: (NodeJS.ProcessEnv | undefined)[] = [];
  t.after(() => {
    childProcess.spawnSync = real;
    syncBuiltinESMExports();
    for (const [k, v] of before) {
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    }
  });
  childProcess.spawnSync = ((path: string, args: string[], o: { env?: NodeJS.ProcessEnv }) => {
    seen.push(o.env);
    return real(path, args, o);
  }) as typeof real;
  syncBuiltinESMExports();
  Object.assign(process.env, given);
  openDataDir(join(root, 'data'));
  assert.deepEqual(seen, [{ ...given, LC_ALL: 'C' }]);
});

test('store.listed_file_goes: a file that is gone when its rights are read does not stop a start', (t) => {
  const root = tempRoot(t);
  assert.equal(withExtraEntries([root, join(root, 'gone-by-now')]), undefined);
});
