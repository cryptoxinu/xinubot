import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import { putMeta } from '../../src/backup/claim.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { DISK_FLOOR } from '../../src/engine/disk.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { openExport } from '../../src/export/open.ts';
import { exportById, exportsWith, nowMaking } from '../../src/export/rows.ts';
import { worksOf } from '../../src/export/notes.ts';
import { Exports } from '../../src/export/service.ts';
import { putTombstone } from '../../src/memory/tombstones.ts';
import { type BackupLab, backupLab } from '../support/backup-lab.ts';
import { type OwnKey, everythingIn, filesIn, newExportKey } from '../support/export-lab.ts';
import { DAY, HOUR } from '../support/jobs-lab.ts';
import { onEnd } from '../support/on-end.ts';
import { insert } from '../support/seed-rows.ts';
import { DEVICE } from '../support/temp-store.ts';

const OTHER = 'dev_01JZ0000000000000000000009';
const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;

interface Lab {
  lab: BackupLab;
  exports: Exports;
  key: OwnKey;
  /** What the rest of the daemon says. */
  is: { restored: boolean; lacks: boolean; free: number };
  begin(o?: { recovery?: string; space?: string }): string;
  state(id: string): string;
  /** Those that lie in `exports/`. */
  lies(): string[];
  forget(id: string): void;
  /** What a new process does. */
  restart(): Promise<void>;
  notices(): string[];
}
const held: (() => void)[] = [];
async function exportsOf(t: TestContext): Promise<Lab> {
  const lab = await backupLab(t, { space: 'personal' });
  for (const id of [DEVICE, OTHER])
    insert(lab.store, 'devices', [
      {
        ...{ id, name: 'A phone', kind: 'phone', host_installed: 0, state: 'enrolled', sign_pub: id },
        ...{ sign_key_id: id, namespaces: '[]', capabilities: '[]', last_seen_at: 0, created_at: 0 },
      },
    ]);
  const is = { restored: false, lacks: false, free: 1000 * DISK_FLOOR };
  const make = (): Exports =>
    new Exports({
      ...{ clock: lab.clock, log: lab.log, newId: lab.newId, dir: lab.dir, store: () => lab.store },
      runner: () => lab.runner,
      works: (r) => worksOf(r, lab.home.view(r)),
      waitsAfterRestore: () => is.restored,
      ledgerLacks: () => is.lacks,
      free: () => Promise.resolve(is.free),
    });
  const folder = join(lab.dir.root, 'exports');
  const key = await newExportKey();
  const x: Lab = {
    ...{ lab, key, is, exports: make() },
    begin: ({ recovery, space = 'personal' } = {}) =>
      lab.store.tx((tx) =>
        x.exports.begin(
          tx,
          { space, recipients: { key: key.recipient, ...(recovery === undefined ? {} : { recovery }) } },
          DEVICE,
        ),
      ),
    state(id) {
      const e = lab.store.readTx((r) => exportById(r, id));
      return e?.why === null ? e.state : `${e?.state} ${e?.why}`;
    },
    lies: () =>
      readdirSync(folder, { recursive: true, withFileTypes: true }).flatMap((f) =>
        f.isFile() ? [f.name] : [],
      ),
    forget: (id) =>
      lab.store.tx((tx) => {
        const match = { refs: [id], keyDigests: [], valueDigests: [] };
        const about = { id: lab.newId('tmb'), kind: 'item', match, reason: '', mode: 'suppress' } as const;
        putTombstone(tx, { ...about, at: lab.clock.now() });
        tx.append({ type: 'health.changed', payload: { component: 'test', state: 'ok' } });
      }),
    async restart() {
      await x.exports.close();
      lab.clock.forget();
      x.exports = make();
      x.exports.start();
    },
    notices: () =>
      lab.store
        .readTx((r) => r.prepare("SELECT body FROM cards WHERE kind = 'notice'").all())
        .map((c) => (JSON.parse(String(c['body'])) as { code: string }).code),
  };
  x.exports.start();
  // Before the store closes, and whoever is held there goes on.
  onEnd(t, () => x.exports.close());
  onEnd(t, () => {
    watchFaults(null);
    for (const go of held.splice(0)) go();
  });
  return x;
}
/** Holds the making at this step until `go`, or until the test has ended. */
function heldAt(point: string): { there: Promise<void>; go: () => void; times: () => number } {
  const [there, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  held.push(() => go.resolve());
  let n = 0;
  watchFaults((p) => {
    if (p !== point) return;
    n += 1;
    if (n > 1) return;
    there.resolve();
    return go.promise;
  });
  return { there: there.promise, go: () => go.resolve(), times: () => n };
}

test('export.made: it is ready, only the device that signed has it, and it is gone when that device has saved it', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('the words of the owner', 5000);
  const id = x.begin();
  assert.equal(x.state(id), 'waiting');
  await x.exports.idle();
  assert.equal(x.state(id), 'ready');
  assert.deepEqual(x.lies(), [`${id}.tar.age`], 'and no plain copy');
  assert.ok(x.notices().includes('export_ready'));

  const file = x.exports.file(id, DEVICE);
  const bytes = readFileSync(file.path);
  assert.deepEqual([sha256Hex(bytes), bytes.length], [file.sha256, file.size]);
  assert.ok(!bytes.includes('the words of the owner'));
  const theirs = join(x.lab.dir.root, '..', 'outside', 'saved');
  await openExport({ file: file.path, key: x.key.text, folder: theirs, mark: () => Promise.resolve() });
  assert.match(everythingIn(filesIn(theirs)), /the words of the owner/);

  const { store } = x.lab;
  for (const ask of [
    () => x.exports.file(id, OTHER),
    () => store.tx((tx) => x.exports.state(tx, id, OTHER)),
    () => store.tx((tx) => x.exports.saved(tx, id, OTHER, file.sha256)),
    () => store.tx((tx) => x.exports.end(tx, id, OTHER)),
  ])
    assert.throws(ask, { code: 'not_found' });
  assert.throws(
    () => store.tx((tx) => x.exports.saved(tx, id, DEVICE, '0'.repeat(64))),
    reasonIs('other_file'),
  );
  assert.throws(() => x.begin(), reasonIs('export_running'));
  assert.equal(x.state(id), 'ready');
  const saved = store.tx((tx) => x.exports.saved(tx, id, DEVICE, file.sha256));
  assert.deepEqual([saved.state, x.lies()], ['saved', []]);
  // An answer that was lost is asked for once more.
  assert.equal(store.tx((tx) => x.exports.saved(tx, id, DEVICE, file.sha256)).state, 'saved');
  assert.throws(() => x.exports.file(id, DEVICE), reasonIs('export_not_ready'));
  // And another one may follow. The device finds both again, and no other device does.
  const next = x.begin();
  const told = (device: string): string[] =>
    store.readTx((r) => x.exports.list(r, device).map((e) => `${e.id} ${e.state}`));
  assert.deepEqual(told(DEVICE).toSorted(), [`${id} saved`, `${next} ${x.state(next)}`].toSorted());
  assert.deepEqual(told(OTHER), []);
});

test('export.ready_alone: when a device hears that it is ready, the plain copy it was made from is gone', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('the words of the owner');
  const told = heldAt('after_export_ready');
  const id = x.begin();
  await told.there;
  assert.equal(x.state(id), 'ready');
  assert.deepEqual(x.lies(), [`${id}.tar.age`]);
  told.go();
  await x.exports.idle();
});

test('export.locks: with a recovery key it goes along, and the one of an older key is refused', async (t) => {
  const x = await exportsOf(t);
  const [now, before] = await Promise.all([1, 2].map(() => deriveBundle(randomBytes(32))));
  const pub = now?.exportPub ?? '';
  x.lab.store.tx((tx) => putMeta(tx, 'export_recovery_pub', pub, 0));
  assert.equal((await x.exports.preview('personal', DEVICE)).recovery, pub);
  assert.throws(() => x.begin(), reasonIs('other_recovery'));
  assert.throws(() => x.begin({ recovery: before?.exportPub ?? '' }), reasonIs('other_recovery'));
  assert.equal(x.lab.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM exports').get())?.['n'], 0);
  const id = x.begin({ recovery: pub });
  await x.exports.idle();
  assert.equal(x.state(id), 'ready');
  assert.throws(() => x.begin({ space: 'garden' }), { code: 'invalid_argument' });
});

test('export.look: a preview queued before shutdown cannot start another plain copy afterwards', async (t) => {
  const x = await exportsOf(t);
  const look = x.exports.preview('personal', DEVICE);
  const stopped = assert.rejects(look, { details: { reason: 'stopped' } });
  await x.lab.runner.close();
  await stopped;
  assert.deepEqual(x.lies(), []);
});

test('export.look: the preview leaves no copy behind, and says how much room is missing', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('a photo', 12_000_000);
  const look = await x.exports.preview('personal', DEVICE);
  assert.deepEqual([look.messages, look.files, look.short, look.recovery], [1, 1, undefined, undefined]);
  assert.ok(look.size > 12_000_000);
  assert.deepEqual(x.lies(), []);
  // A device that did not wait for the answer gets it when it asks again, and not another copy.
  assert.equal(await x.exports.preview('personal', DEVICE), look);
  assert.notEqual(await x.exports.preview('work', DEVICE), look);
  // Enough for the copy that it looks at, and not for the export.
  x.is.free = DISK_FLOOR + 10_000_000;
  const { short } = await x.exports.preview('personal', DEVICE);
  assert.equal(short, Math.ceil(1.5 * look.size) - 10_000_000);
  x.is.free = DISK_FLOOR;
  await x.lab.clock.advance(60_000);
  await assert.rejects(x.exports.preview('personal', DEVICE), { code: 'disk_low' });
  assert.deepEqual(x.lies(), []);
});

test('export.beside_no_backup: an export and a backup wait for each other', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('a photo', 1000);
  const making = heldAt('before_export_made');
  const id = x.begin();
  await making.there;
  let isDone = false;
  const run = x.lab.runner.run('nightly').then(() => (isDone = true));
  await new Promise((go) => setTimeout(go, 100));
  assert.deepEqual([isDone, x.lab.sets().length], [false, 0]);
  making.go();
  await run;
  assert.equal(x.state(id), 'ready', 'and the backup is made after it');

  const copying = heldAt('after_snapshot');
  const next = x.lab.runner.run('nightly');
  await copying.there;
  x.lab.store.tx((tx) => x.exports.end(tx, id, DEVICE));
  // The first set has brought the second lock.
  const second = x.begin({ recovery: x.lab.key.exportPub ?? '' });
  await new Promise((go) => setTimeout(go, 100));
  assert.equal(x.state(second), 'waiting');
  copying.go();
  await next;
  await x.exports.idle();
  assert.equal(x.state(second), 'ready');
});

test('export.purge_during: what is written while something is forgotten is thrown away and made again, three times at most', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('OUT-WORDS that go');
  const row = x.lab.store.readTx((r) => r.prepare('SELECT id FROM messages ORDER BY n DESC LIMIT 1').get());
  await x.lab.say('IN-WORDS');
  const open = async (id: string, name: string): Promise<string> => {
    const folder = join(x.lab.dir.root, '..', 'outside', name);
    const file = x.exports.file(id, DEVICE).path;
    await openExport({ file, key: x.key.text, folder, mark: () => Promise.resolve() });
    return everythingIn(filesIn(folder));
  };
  const making = heldAt('after_export_made');
  const id = x.begin();
  await making.there;
  x.forget(String(row?.['id']));
  making.go();
  await x.exports.idle();
  assert.deepEqual([x.state(id), making.times()], ['ready', 2]);
  const all = await open(id, 'one');
  assert.ok(all.includes('IN-WORDS') && !all.includes('OUT-WORDS'));

  // One that is ready and not saved goes the same way.
  const { path, sha256, isGood } = x.exports.file(id, DEVICE);
  const before = readFileSync(path);
  const last = x.lab.store.readTx((r) => r.prepare('SELECT id FROM messages ORDER BY n DESC LIMIT 1').get());
  x.forget(String(last?.['id']));
  assert.equal(isGood(), false, 'what is on its way ends');
  assert.throws(() => x.lab.store.tx((tx) => x.exports.saved(tx, id, DEVICE, sha256)), { code: 'conflict' });
  await x.exports.idle();
  assert.equal(x.state(id), 'ready');
  assert.ok(!before.equals(readFileSync(path)));
  assert.ok(!(await open(id, 'two')).includes('IN-WORDS'));

  x.forget('msg_01JZ0000000000000000000001');
  await x.exports.idle();
  assert.equal(x.state(id), 'ready');
  x.forget('msg_01JZ0000000000000000000002');
  await x.exports.idle();
  assert.deepEqual([x.state(id), x.lies()], ['failed purged', []]);
  assert.ok(x.notices().includes('export_failed'));
});

test('export.halted: a purge finds no plain copy once it has stopped the backups, and the export goes on after it', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('the words');
  const making = heldAt('before_export_made');
  const id = x.begin();
  await making.there;
  assert.ok(x.lies().includes('db.sqlite'));
  await x.lab.runner.stop();
  assert.ok(!x.lies().includes('db.sqlite'), 'no plain copy');
  making.go();
  await x.exports.idle();
  assert.equal(x.state(id), 'ready');
  // It was no purge, so it does not count.
  assert.equal(x.lab.store.readTx((r) => exportById(r, id))?.again, 0);
});

test('export.kills: a new process deletes what lies there and begins again, within the day of the signature', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('the words');
  const making = heldAt('before_export_made');
  const id = x.begin();
  await making.there;
  // As a kill leaves it: the row says that it is made, and halves lie there.
  const folder = join(x.lab.dir.root, 'exports', 'half');
  mkdirSync(folder);
  writeFileSync(join(folder, 'db.sqlite'), 'plain');
  const over = x.restart();
  making.go();
  await over;
  assert.ok(!existsSync(folder));
  await x.exports.idle();
  assert.equal(x.state(id), 'ready');
  // One that was ready is made again too, and not offered before.
  writeFileSync(join(x.lab.dir.root, 'exports', `${id}.tar.age`), 'half');
  await x.restart();
  await x.exports.idle();
  assert.equal(x.state(id), 'ready');
  assert.ok(x.exports.file(id, DEVICE).size > 1000);
  // One that brings the daemon down each time is given up.
  for (const then of ['ready', 'ready', 'failed error']) {
    await x.exports.close();
    x.lab.store.tx((tx) => nowMaking(tx, id));
    await x.restart();
    await x.exports.idle();
    assert.equal(x.state(id), then);
  }
});

test('export.over: the file goes after a day, with the word of the owner, and with the device that signed', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('the words');
  const made = async (): Promise<string> => {
    const id = x.begin();
    await x.exports.idle();
    assert.deepEqual([x.state(id), x.lies().length], ['ready', 1]);
    return id;
  };
  const first = await made();
  await x.lab.clock.advance(DAY - HOUR);
  assert.equal(x.state(first), 'ready');
  await x.lab.clock.advance(HOUR);
  assert.deepEqual([x.state(first), x.lies()], ['stopped expired', []]);

  const second = await made();
  const { isGood } = x.exports.file(second, DEVICE);
  assert.equal(x.lab.store.tx((tx) => x.exports.end(tx, second, DEVICE)).state, 'stopped');
  assert.deepEqual([x.state(second), x.lies(), isGood()], ['stopped owner', [], false]);

  const making = heldAt('before_export_made');
  const third = x.begin();
  await making.there;
  x.lab.store.tx((tx) => x.exports.end(tx, third, DEVICE));
  making.go();
  await x.exports.idle();
  assert.deepEqual([x.state(third), x.lies()], ['stopped owner', []]);
  watchFaults(null);

  const fourth = await made();
  x.lab.store.tx((tx) => {
    tx.prepare("UPDATE devices SET state = 'revoked', revoked_at = 1 WHERE id = ?").run([DEVICE]);
    tx.append({ type: 'health.changed', payload: { component: 'test', state: 'ok' } });
  });
  assert.deepEqual([x.state(fourth), x.lies()], ['stopped owner', []]);
});

test('export.disk_full: it fails with the bytes that are missing, before it starts and on the way, and leaves nothing', async (t) => {
  const x = await exportsOf(t);
  await x.lab.say('a photo', 200_000);
  x.is.free = DISK_FLOOR;
  const first = x.begin();
  await x.exports.idle();
  assert.deepEqual([x.state(first), x.lies()], ['failed disk_full', []]);
  assert.ok((x.lab.store.readTx((r) => exportById(r, first))?.short ?? 0) > 0);
  // There is room for the copy of the database, and none for the export.
  const { size } = await (async () => {
    x.is.free = 1000 * DISK_FLOOR;
    return x.exports.preview('personal', DEVICE);
  })();
  watchFaults((p) => {
    if (p === 'after_snapshot') x.is.free = DISK_FLOOR + 1000;
  });
  const second = x.begin();
  await x.exports.idle();
  const e = x.lab.store.readTx((r) => exportById(r, second));
  assert.deepEqual([e?.why, e?.short, x.lies()], ['disk_full', Math.ceil(1.5 * size) - 1000, []]);
  watchFaults(null);
  // The backup of that night goes on.
  assert.ok((await x.lab.runner.run('nightly')).set !== '');
});

test('export.after_restore: nothing is exported before the owner has resumed, or while the ledger may lack a purge', async (t) => {
  const x = await exportsOf(t);
  x.is.restored = true;
  assert.throws(() => x.begin(), reasonIs('restore'));
  assert.throws(() => x.exports.preview('personal', DEVICE), reasonIs('restore'));
  x.is.restored = false;
  x.is.lacks = true;
  assert.throws(() => x.begin(), reasonIs('ledger_missing'));
  x.is.lacks = false;
  x.begin();
});

test('export.purge_after: a purge names the saved exports of the space that were taken after the thing came', async (t) => {
  const x = await exportsOf(t);
  const messages = (): string[] =>
    x.lab.store
      .readTx((r) => r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY n").all())
      .map((m) => String(m['id']));
  await x.lab.say('before it');
  await x.lab.clock.advance(HOUR);
  const id = x.begin();
  await x.exports.idle();
  const takenAt = x.lab.clock.now();
  const withIt = (refs: string[]): number[] => x.lab.store.readTx((r) => exportsWith(r, refs));
  assert.deepEqual(withIt(messages()), [], 'nobody has it yet');
  x.lab.store.tx((tx) => x.exports.saved(tx, id, DEVICE, x.exports.file(id, DEVICE).sha256));
  await x.lab.clock.advance(HOUR);
  await x.lab.say('after it');
  const [first = '', second = ''] = messages();
  assert.deepEqual([withIt([first]), withIt([second])], [[takenAt], []]);
  // One of the other space does not count.
  insert(x.lab.store, 'threads', [
    {
      ...{ id: 'thr_01JZ0000000000000000000077', bot: 'main', space: 'work', title: '', session_no: 1 },
      ...{ taint_sources: '[]', labels: '{}', created_at: 0 },
    },
  ]);
  assert.deepEqual(withIt(['thr_01JZ0000000000000000000077']), []);
});
