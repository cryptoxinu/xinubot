import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PATHS, TABLES_IN, TABLES_OUT, readSetName, setName } from '../../src/backup/set.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { backupLab } from '../support/backup-lab.ts';
import { NO_LABELS, codeIs, tempStore } from '../support/temp-store.ts';

const inventory = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../proto/schema/store.json'), 'utf8'),
) as {
  tables: Record<string, unknown>;
  fts: Record<string, { source: string }>;
  paths: Record<string, unknown>;
};

const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;

test('set.allowlist: every table and every path of the inventory is in a set or left out on purpose', (t) => {
  const s = tempStore(t);
  const tables = s.store.readTx((r) =>
    r
      .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
      .all()
      .map((x) => String(x['name']))
      .filter((n) => !n.startsWith('sqlite_')),
  );
  const missing = [...new Set([...tables, ...Object.keys(inventory.tables)])].filter(
    (n) => !TABLES_IN.has(n) && !(n in TABLES_OUT),
  );
  assert.deepEqual(missing, [], 'say in backup/set.ts whether a set holds these tables');
  assert.deepEqual(
    Object.keys(TABLES_OUT).filter((n) => TABLES_IN.has(n)),
    [],
  );
  assert.deepEqual(
    Object.keys(inventory.paths).filter((p) => !(p in PATHS)),
    [],
    'say in backup/set.ts whether a set holds these paths',
  );
  // What a start really makes in the data folder, too.
  const known = Object.keys(PATHS).map((p) => p.split('/')[0]);
  const there = readdirSync(s.dir.root).filter((n) => !/^xinu\.db-/.test(n));
  assert.deepEqual(
    there.filter((n) => !known.includes(n)),
    [],
  );
  // An index over rows that are left out would still hold their words.
  for (const [index, { source }] of Object.entries(inventory.fts)) assert.ok(!(source in TABLES_OUT), index);
});

test('set.claude_logins: a plan sign-in folder is never copied into a set (LN-39, L86)', async (t) => {
  // A login is not ours to carry: `claude/logins/<account>/` stands in PATHS as left out, so a backup never copies it.
  // After a restore or a way-back the owner signs in again (its account row needs signing in again); a purge takes the
  // folder with the account. Here we prove the backup half: a token placed in the login folder reaches no set.
  assert.deepEqual(PATHS['claude/logins/<account>/'], { out: 'plan sign-ins; the owner signs in again' });
  const lab = await backupLab(t);
  await lab.say('a message that stays', 5000);
  const canary = `login-canary-${randomBytes(8).toString('hex')}`;
  const dir = join(lab.dir.root, 'claude', 'logins', 'acc_00000000000000000000000001');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = join(dir, 'credentials.json');
  writeFileSync(token, canary, { mode: 0o600 });

  const { set } = await lab.runner.run('nightly');
  const opened = await lab.open(set);
  assert.ok(!opened.bytes.includes(canary), 'the sign-in token is in the set');
  assert.ok(!readdirSync(lab.to.root, { recursive: true }).join('\n').includes('credentials.json'));
  // The live sign-in is left exactly as it was: a backup reads it, it does not move or erase it.
  assert.equal(readFileSync(token, 'utf8'), canary);
});

test('the name of a set says when it was taken and how far it goes', () => {
  const at = Date.UTC(2027, 0, 5, 3, 30, 9);
  assert.equal(setName(at, 3, 42), '20270105T033009Z-e3-s42');
  assert.deepEqual(readSetName('20270105T033009Z-e3-s42'), {
    name: '20270105T033009Z-e3-s42',
    at,
    epoch: 3,
    headSeq: 42,
  });
  for (const no of ['20271305T033009Z-e3-s42', '20270105T033009Z-e03-s42', '..', '20270105T033009Z-e3', ''])
    assert.equal(readSetName(no), null, no);
});

test('set.no_cache: a canary in each place that is left out is in no byte of a set', async (t) => {
  const lab = await backupLab(t);
  const { store, dir, clock } = lab;
  const kept = await lab.say('a message that stays', 5000);
  const canary = `canary-${randomBytes(8).toString('hex')}`;
  // A page that only the cache refers to, and one that a message has too.
  const put = async (text: string): Promise<string> => {
    const data = Buffer.from(text);
    const about = { mediaType: 'text/plain', origin: 'untrusted', labels: NO_LABELS, maxBytes: 1e6 } as const;
    return (await lab.blobs.put(new Blob([data]).stream(), about)).sha256;
  };
  const only = await put(`${canary} the page of the cache`);
  const version = await put(`${canary} the version before`);
  store.tx((tx) => {
    const row = tx.prepare(
      `INSERT INTO cache (key, space, kind, blob, labels, fetched_at, ttl, created_at) VALUES (?, 'work', 'fetch', ?, ?, 0, 9, 0)`,
    );
    for (const [i, sha] of [only, only, String(kept)].entries()) {
      row.run([`${canary}-${i} ${'x'.repeat(5000)}`, sha, JSON.stringify(NO_LABELS)]);
      lab.blobs.addRef(tx, sha);
    }
    // A version of a file of the owner that a bot changed.
    tx.prepare(
      `INSERT INTO kept_files (run_id, folder_id, path, old_blob, new_digest, not_after, state, created_at)
       VALUES ('r', 'f', ?, ?, 'x', 9, 'written', 0)`,
    ).run([`/${canary}/plan.md ${'x'.repeat(5000)}`, version]);
    lab.blobs.addRef(tx, version);
    tx.prepare('INSERT INTO apple_lists(device_id, snapshot, pending, created_at) VALUES (?, ?, ?, 0)').run([
      'mac',
      JSON.stringify({ lists: [{ id: 'a', title: canary }], items: [] }),
      JSON.stringify([{ key: 'first', list: 'a', title: canary }]),
    ]);
  });
  for (const place of [
    'workspaces',
    'quarantine',
    'profiles',
    'logs',
    'runtimes',
    'vm',
    'extensions',
    'previous',
    'try',
    'run',
  ])
    writeFileSync(join(dir.root, place, 'canary'), canary, { mode: 0o600 });

  const { set } = await lab.runner.run('nightly');
  const opened = await lab.open(set);
  assert.deepEqual(
    opened.manifest.blobs.map((b) => b.plain),
    [kept],
  );
  assert.ok(!opened.bytes.includes(canary), 'the canary is in the set');
  assert.ok(opened.bytes.includes('a message that stays'));
  opened.db((db) => {
    for (const table of ['cache', 'kept_files', 'apple_lists'])
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.['n'], 0, table);
    assert.equal(db.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get(kept)?.['refs'], 1);
  });
  // Nor in a name that everybody may read there, and the live rows are as they were.
  assert.ok(!readdirSync(lab.to.root, { recursive: true }).join('\n').includes(String(kept)));
  store.readTx((r) => {
    assert.equal(r.prepare('SELECT count(*) AS n FROM cache').get()?.['n'], 3);
    assert.equal(r.prepare('SELECT count(*) AS n FROM kept_files').get()?.['n'], 1);
    assert.equal(
      r.prepare("SELECT pending ->> '$[0].title' AS title FROM apple_lists").get()?.['title'],
      canary,
    );
    assert.equal(r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([only])?.['refs'], 2);
  });
  assert.equal(opened.manifest.at, clock.now());
});

test('set.consistency: commits, new files and a sweep during a run, and the set is still one state', async (t) => {
  const lab = await backupLab(t);
  await lab.say('before', 3000);
  const gone = await lab.say('will go', 4000);
  // Its only reference goes after the copy was made, and the sweep takes the file.
  let point = '';
  watchFaults(async (p) => {
    if (p === 'after_snapshot' && point === '') {
      point = p;
      await lab.edit({ path: 'bots/ada/SOUL.md', text: 'a later soul\n' });
      await lab.say('during', 3000);
      lab.store.tx((tx) => lab.blobs.dropRef(tx, String(gone)));
      await lab.clock.advance(25 * 60 * 60 * 1000);
      assert.equal(await lab.blobs.sweep(0), 1);
    }
  });
  t.after(() => watchFaults(null));
  const { set } = await lab.runner.run('nightly');
  const opened = await lab.open(set);
  const soul = readFileSync(join(opened.folder, 'home/bots/ada/SOUL.md'), 'utf8');
  assert.equal(
    opened.db((db) => db.prepare("SELECT value FROM meta WHERE key = 'home_commit'").get()?.['value']),
    opened.manifest.homeCommit,
  );
  // The first copy named a file that is gone, so the set is of the second one, which has all that came meanwhile.
  assert.equal(soul, 'a later soul\n');
  assert.equal(opened.manifest.blobs.length, 2);
  assert.ok(opened.bytes.includes('during'));
});

test('a blob is sent once, also after the index was lost, and nothing plain stays behind', async (t) => {
  const lab = await backupLab(t);
  await lab.say('one', 10_000);
  await lab.say('two', 20_000);
  const blobsPut = (): number => lab.to.calls.splice(0).filter((c) => c.startsWith('put blobs/')).length;
  await lab.runner.run('nightly');
  assert.equal(blobsPut(), 2);
  await lab.say('three', 5000);
  lab.restart();
  await lab.runner.run('nightly');
  assert.equal(blobsPut(), 1);
  // Lost, or not to be read: made again from the manifests.
  for (const text of [null, '{"v":1', '{"v":1,"fingerprint":"0000000000000000","blobs":{},"sets":{}}']) {
    const path = join(lab.dir.root, 'backup-index.json');
    if (text === null) rmSync(path);
    else writeFileSync(path, text);
    lab.restart();
    await lab.runner.run('owner');
    assert.equal(blobsPut(), 0);
  }
  // One that somebody took away over there is sent again.
  const [some] = readdirSync(join(lab.to.root, 'blobs'));
  rmSync(join(lab.to.root, 'blobs', String(some)));
  const last = await lab.runner.run('owner');
  assert.equal(blobsPut(), 1);
  await lab.open(last.set);
  assert.deepEqual(lab.sets(), [last.set]);
  for (const folder of ['staging', 'outbox', 'inbox'])
    assert.deepEqual(readdirSync(join(lab.dir.root, 'backup', folder)), [], folder);
});

test('what lies at the destination gives nothing away, and is not written before it is whole', async (t) => {
  const lab = await backupLab(t);
  await lab.say('the word is mulberry', 4000);
  await lab.runner.run('nightly');
  const files = readdirSync(lab.to.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const f of files) {
    const data = readFileSync(join(f.parentPath, f.name));
    if (f.name === 'format.json') {
      assert.deepEqual(JSON.parse(data.toString()), { v: 1, fingerprint: lab.key.fingerprint });
      continue;
    }
    assert.ok(data.toString('latin1').startsWith('age-encryption.org/v1\n'), f.name);
    if (f.parentPath.endsWith('blobs'))
      assert.equal(`${createHash('sha256').update(data).digest('hex')}.age`, f.name);
  }
  assert.equal(files.filter((f) => f.name.startsWith('.')).length, 0);
  assert.ok(!lab.lines.join('').includes(lab.key.macKey));
  assert.ok(existsSync(join(lab.to.root, 'ledger.age')) === false, 'the ledger is the part of its own lane');
});

test('one run at a time, and none without a place, a key or room', async (t) => {
  const lab = await backupLab(t);
  const first = lab.runner.run('nightly');
  await assert.rejects(lab.runner.run('owner'), reasonIs('busy'));
  await first;
  lab.free = 5 * 1024 ** 3;
  await assert.rejects(lab.runner.run('owner'), codeIs('disk_low'));
  lab.free = 100 * 1024 ** 3;
  lab.to.freeBytes = 64 * 1024 ** 2;
  await assert.rejects(lab.runner.run('owner'), reasonIs('destination_full'));
  lab.to.freeBytes = null;
  lab.to.present = false;
  await assert.rejects(lab.runner.run('owner'), reasonIs('destination_missing'));
  lab.to.present = true;
  assert.equal(lab.sets().length, 1);
  await lab.runner.run('owner');
  assert.equal(lab.sets().length, 1, 'of two sets of one day the newer stays');
});
