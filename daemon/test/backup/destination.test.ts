import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { FolderDestination } from '../../src/backup/folder-destination.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { BackupRunner } from '../../src/backup/service.ts';
import { metaOf } from '../../src/backup/claim.ts';
import { backupLab, plainFiles } from '../support/backup-lab.ts';
import { tempRoot, tempStore, typed, DEVICE } from '../support/temp-store.ts';

const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;

test('snapshot.under_writes: 200 copies under a busy writer are each one state, and none starts over', async (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  let [said, busy] = [0, true];
  // Two rows of one transaction: a copy that is no single state would hold one without the other.
  const say = (): void => {
    s.store.tx((tx) => {
      const clientOpId = `op-${++said}`;
      tx.acceptOwnerMessage({ threadId, clientOpId, deviceId: DEVICE, blocks: typed('x'.repeat(300)) });
      tx.prepare(
        `INSERT INTO meta (key, value, created_at) VALUES ('said', ?, 0)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run([String(said)]);
    });
  };
  for (let i = 0; i < 3000; i++) say();
  let waited = 0;
  const writer = (async () => {
    while (busy) {
      const began = performance.now();
      say();
      waited = Math.max(waited, performance.now() - began);
      await new Promise(setImmediate);
    }
  })();
  let [most, last, pages] = [0, 0, 0];
  const path = join(s.dir.root, 'copy.sqlite');
  for (let i = 0; i < 200; i++) {
    const before = said;
    let steps = 0;
    await s.store.snapshotInto(path, () => (steps += 1) > 0);
    most = Math.max(most, steps);
    pages = statSync(path).size / 4096;
    const db = new DatabaseSync(path);
    assert.equal(db.prepare('PRAGMA quick_check').get()?.['quick_check'], 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    const row = db.prepare('SELECT count(*) AS n FROM messages').get();
    const told = db.prepare("SELECT value FROM meta WHERE key = 'said'").get();
    db.close();
    rmSync(path);
    assert.equal(Number(row?.['n']), Number(told?.['value']));
    assert.ok(Number(row?.['n']) >= before, 'what was committed before it is in it');
    last = Number(row?.['n']);
  }
  busy = false;
  await writer;
  assert.ok(last > 3000, 'the writer went on meanwhile');
  // The database grows during the copies, so there is room for that, and for no second pass over it.
  assert.ok(most <= Math.ceil(pages / 256) + 2, `${most} steps for ${pages} pages`);
  t.diagnostic(`${said} commits, the slowest took ${waited.toFixed(1)} ms`);
});

test('a copy that takes too long is given up, and nothing of it stays', async (t) => {
  const lab = await backupLab(t);
  for (let i = 0; i < 3000; i++) await lab.say('y'.repeat(400));
  const copy = lab.store.snapshotInto.bind(lab.store);
  Object.assign(lab.store, {
    snapshotInto: (path: string, goOn: () => boolean) =>
      copy(path, () => {
        void lab.clock.advance(16 * 60 * 1000);
        return goOn();
      }),
  });
  await assert.rejects(lab.runner.run('nightly'), reasonIs('snapshot_slow'));
  assert.deepEqual([lab.sets(), plainFiles(lab.dir.root)], [[], []]);
});

test('claim.two_hosts: the install that was replaced writes nothing more, and a broken claim ends no backups', async (t) => {
  const lab = await backupLab(t);
  await lab.say('here');
  await lab.runner.run('nightly');
  const id = lab.store.readTx((r) => metaOf(r, 'install_id'));
  assert.match(String(id), /^[0-9a-f-]{36}$/);
  // Damaged: read from the newest set, which is ours.
  const claim = join(lab.to.root, 'claim.age');
  writeFileSync(claim, 'nonsense');
  await lab.say('still here');
  await lab.runner.run('nightly');
  assert.notEqual(readFileSync(claim, 'utf8'), 'nonsense');

  // Another Mac has restored from here: a new name, and an epoch above.
  const other = await backupLab(t);
  other.store.bumpEpoch('restore', 50);
  const theirs = new BackupRunner({ ...other.parts, destination: () => lab.to, key: lab.parts.key });
  await theirs.run('nightly');
  const [sets, calls] = [lab.sets(), lab.to.calls.length];
  await lab.say('too late');
  await assert.rejects(lab.runner.run('nightly'), reasonIs('superseded'));
  await assert.rejects(lab.runner.copyLedger(), reasonIs('superseded'));
  assert.equal(lab.superseded, 2);
  assert.deepEqual([lab.sets(), lab.to.calls.length], [sets, calls]);
  // And also when their claim is gone.
  rmSync(claim);
  await assert.rejects(lab.runner.run('nightly'), reasonIs('superseded'));
  await theirs.run('nightly');
});

test('a folder of another key or of a newer version is left alone', async (t) => {
  const lab = await backupLab(t);
  await lab.runner.run('nightly');
  const calls = lab.to.calls.length;
  const key = await deriveBundle(randomBytes(32));
  const wrong = new BackupRunner({ ...lab.parts, key: () => Promise.resolve(key) });
  await assert.rejects(wrong.run('nightly'), reasonIs('other_key'));
  await assert.rejects(wrong.verify(), reasonIs('other_key'));
  const format = join(lab.to.root, 'format.json');
  const said = JSON.parse(readFileSync(format, 'utf8')) as object;
  writeFileSync(format, JSON.stringify({ ...said, v: 2 }));
  await assert.rejects(lab.runner.run('nightly'), reasonIs('format_newer'));
  assert.equal(lab.to.calls.length, calls);
});

test('a changed byte, a lost file and a bad write are found, and a set that fails does not count', async (t) => {
  const lab = await backupLab(t);
  await lab.say('one', 3000);
  const { set } = await lab.runner.run('nightly');
  assert.ok((await lab.runner.verify()).every((c) => c.ok));
  const [blob = ''] = readdirSync(join(lab.to.root, 'blobs'));
  const path = join(lab.to.root, 'blobs', blob);
  const bytes = readFileSync(path);
  rmSync(path);
  const checks = await lab.runner.verify(set);
  assert.deepEqual(
    checks.filter((c) => !c.ok).map((c) => [c.name, c.detail]),
    [['blobs', '1 of 1 are missing']],
  );
  assert.equal(lab.runner.newestGood(), null);
  writeFileSync(path, bytes);
  const manifest = join(lab.to.root, 'sets', set, 'manifest.age');
  const sealed = readFileSync(manifest);
  sealed[sealed.length - 3] = (sealed.at(-3) ?? 0) ^ 1;
  writeFileSync(manifest, sealed);
  assert.deepEqual(await lab.runner.verify(set), [{ name: 'manifest', ok: false, detail: 'set_damaged' }]);

  // A disk that says it wrote and did not.
  const before = lab.sets();
  const put = lab.to.folder.put.bind(lab.to.folder);
  lab.to.folder.put = async (name, from) => {
    const said = await put(name, from);
    return name.endsWith('home.age') ? { ...said, sha256: '0'.repeat(64) } : said;
  };
  await lab.say('two');
  await assert.rejects(lab.runner.run('nightly'), reasonIs('not_as_written'));
  lab.to.folder.put = put;
  assert.deepEqual(lab.sets(), before);
  assert.deepEqual(plainFiles(lab.dir.root), []);
});

test('a missing inbox does not mean the claim is missing from the disk', async (t) => {
  const dataDir = tempRoot(t);
  const root = join(dataDir, 'disk');
  mkdirSync(root, { recursive: true });
  const to = new FolderDestination({ root, dataDir });
  await assert.rejects(to.get('claim.age', join(dataDir, 'claim.age')), { code: 'not_found' });
  writeFileSync(join(root, 'claim.age'), 'ours');
  const target = join(dataDir, 'inbox', 'claim.age');
  await assert.rejects(to.get('claim.age', target), { code: 'ENOENT', path: target });
});

test('a destination that hangs holds up no stop, and one that is slow no answer', async (t) => {
  const lab = await backupLab(t);
  await lab.say('one', 3000);
  const held = Promise.withResolvers<void>();
  const there = Promise.withResolvers<void>();
  lab.to.before = async (name) => {
    if (!name.endsWith('db.age')) return;
    there.resolve();
    await held.promise;
  };
  const run = lab.runner.run('nightly');
  const ended = assert.rejects(run, reasonIs('stopped'));
  await there.promise;
  await lab.say('the store takes this meanwhile');
  await lab.runner.stop();
  assert.deepEqual(plainFiles(lab.dir.root), [], 'no copy is left although the call has not come back');
  held.resolve();
  await ended;
  await lab.runner.idle();
  assert.deepEqual(lab.sets(), []);
  lab.to.before = null;
  await lab.runner.run('nightly');
});

test('nothing outside its own names is written, listed or removed at the destination', async (t) => {
  const lab = await backupLab(t);
  const theirs = join(lab.to.root, 'holiday.jpg');
  writeFileSync(theirs, 'theirs');
  await lab.runner.run('nightly');
  assert.equal(readFileSync(theirs, 'utf8'), 'theirs');
  const to = new FolderDestination({ root: lab.to.root, dataDir: lab.dir.root });
  assert.ok((await to.list('')).every((f) => f.name !== 'holiday.jpg'));
  for (const name of ['../data/xinu.db', 'holiday.jpg', 'sets/../holiday.jpg', '/etc/hosts', 'blobs/x'])
    await assert.rejects(to.remove(name), name);
});
