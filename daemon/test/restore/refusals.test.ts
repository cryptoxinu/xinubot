import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import { openBytes, sealBytes, withTag } from '../../src/backup/seal.ts';
import { XinuError } from '../../src/errors.ts';
import { putMeta } from '../../src/backup/claim.ts';
import { DISK_FLOOR } from '../../src/engine/disk.ts';
import { openOf } from '../../src/store/index.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { openDataDir } from '../../src/store/datadir.ts';
import { type BackupLab, backupLab, flip, plainFiles } from '../support/backup-lab.ts';
import { type NewMac, newMac, step3 } from '../support/new-mac.ts';
import { tempStore } from '../support/temp-store.ts';

const DAY = 24 * 60 * 60 * 1000;

/** Two sets, the older one without the second picture, and the ways to a new Mac. */
async function twoSets(t: TestContext) {
  const lab = await backupLab(t);
  await lab.say('the word quince', 2000);
  await lab.runner.run('nightly');
  await lab.clock.advance(DAY);
  await lab.say('and medlar', 3000);
  await lab.runner.run('nightly');
  const [older = '', newer = ''] = lab.sets();
  return { lab, older, newer, disk: lab.to.root };
}

const nothingThere = (root: string): void => {
  assert.equal(existsSync(join(root, 'xinu.db')), false);
  for (const folder of ['blobs', 'home', 'ledger'])
    assert.deepEqual(existsSync(join(root, folder)) ? readdirSync(join(root, folder)) : [], [], folder);
};

/** Refused with this reason, noted in the journal, and with nothing in place. */
async function refused(
  mac: NewMac,
  reason: string,
  o: { free?: number | (() => number); kept?: true } = {},
): Promise<void> {
  await assert.rejects(step3(mac, o), (e: XinuError) => {
    assert.ok(e instanceof XinuError, String(e));
    assert.equal(e.details?.['reason'] ?? e.code, reason, e.message);
    return true;
  });
  assert.equal(mac.files.journal()?.error, reason);
  assert.deepEqual(plainFiles(mac.root), []);
  if (o.kept !== true) nothingThere(mac.root);
}

/** Writes a manifest again under the key, with something changed. */
async function forge(lab: BackupLab, set: string, change: (m: Record<string, unknown>) => void) {
  const path = join(lab.to.root, 'sets', set, 'manifest.age');
  const text = Buffer.from(await openBytes(path, lab.key, 1e9)).toString();
  const m = JSON.parse(text.split('\n')[0] ?? '') as Record<string, unknown>;
  change(m);
  rmSync(path);
  await sealBytes(Buffer.from(withTag(JSON.stringify(m), lab.key)), path, lab.key);
}
test('restore.refusals: a changed byte in any file of a set puts nothing in place, and the older set restores', async (t) => {
  const { lab, older, newer, disk } = await twoSets(t);
  const { key } = lab;
  const dir = join(disk, 'sets', newer);
  for (const name of ['manifest.age', 'db.age', 'home.age']) {
    const path = join(dir, name);
    const right = readFileSync(path);
    flip(path, -200);
    const mac = newMac(t, { disk, key, set: newer });
    await refused(mac, 'set_damaged');
    writeFileSync(path, right);
    // The same Mac tries again, and it goes on.
    await step3(mac);
    assert.equal(mac.files.journal()?.step, 'placed');
    assert.equal(mac.files.journal()?.error, undefined);
  }
  const blobs = (await lab.open(newer)).manifest.blobs;
  const before = new Set((await lab.open(older)).manifest.blobs.map((b) => b.plain));
  const alone = blobs.find((b) => !before.has(b.plain));
  const path = join(disk, 'blobs', `${alone?.stored}.age`);
  flip(path, -200);
  const mac = newMac(t, { disk, key, set: newer });
  await refused(mac, 'files_lost');
  rmSync(path);
  await refused(mac, 'files_lost');
  // What Xinu Host offers then: the next older set, in the same folder.
  mac.files.write({ v: 1, kind: 'restore', set: older, minEpoch: 1, startedAt: 1, step: 'begun' });
  await step3(mac);
  assert.equal(readdirSync(join(mac.root, 'blobs')).length, blobs.length - 1);
  assert.deepEqual(readdirSync(mac.files.staging), []);
});

test('restore.refusals: another key, a newer version, half a set, an unknown one and no backup at all', async (t) => {
  const { lab, newer, disk } = await twoSets(t);
  const { key } = lab;
  const other: KeyBundle = await deriveBundle(randomBytes(32));
  await refused(newMac(t, { disk, key: other, set: newer }), 'other_key');
  // The right recipient without the right MAC key: what a stranger with the public key could write.
  await refused(newMac(t, { disk, key: { ...key, macKey: other.macKey }, set: newer }), 'set_forged');
  await refused(newMac(t, { disk, key, set: '20200101T000000Z-e1-s1' }), 'file_missing');
  await refused(newMac(t, { disk, key, set: '../sets' }), 'not_found');
  await forge(lab, newer, (m) => (m['schemaVersion'] = Number(m['schemaVersion']) + 1));
  await refused(newMac(t, { disk, key, set: newer }), 'schema_newer');
  rmSync(join(disk, 'sets', newer, 'manifest.age'));
  await refused(newMac(t, { disk, key, set: newer }), 'file_missing');
  rmSync(join(disk, 'format.json'));
  await refused(newMac(t, { disk, key, set: newer }), 'no_backup');
});

test('restore.refusals: a sealed set with a known migration number but different SQL', async (t) => {
  const lab = await backupLab(t);
  lab.store.tx((tx) => putMeta(tx, 'migration:74', 'a'.repeat(64), 1));
  await lab.runner.run('nightly');
  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set: lab.sets()[0] ?? '' });
  await refused(mac, 'schema_newer');
  assert.equal(mac.files.journal()?.step, 'begun');
  assert.deepEqual(readdirSync(mac.files.staging), []);
});

test('restore: a missing lower migration runs when the restored store opens', async (t) => {
  const lab = await backupLab(t);
  lab.store.tx((tx) => {
    // Reconstruct the older fixture in one transaction, restoring its guard before the backup starts.
    const { db } = openOf(tx);
    const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'meta_no_delete'").get()?.['sql'];
    assert.ok(typeof guard === 'string');
    db.exec('DROP TABLE exports; DROP TRIGGER meta_no_delete');
    putMeta(tx, 'migration:49', null, 1);
    db.exec(guard);
  });
  await lab.runner.run('nightly');
  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set: lab.sets()[0] ?? '' });
  await step3(mac);
  assert.equal(mac.files.journal()?.step, 'placed');
  const restored = tempStore(t, { dir: openDataDir(mac.root) });
  restored.raw((db) => {
    assert.ok(db.prepare("SELECT 1 FROM meta WHERE key = 'migration:49'").get());
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exports'").get());
  });
});

test('restore.newer: a set from a newer version says which one, whether it can be read here or not', async (t) => {
  const { lab, older, newer, disk } = await twoSets(t);
  const { key } = lab;
  assert.equal(
    (await lab.open(newer)).manifest.appVersion,
    '1.0.0',
    'the version that ran, not that of a file',
  );
  const same = newMac(t, { disk, key, set: newer });
  await step3(same, { version: '1.0.0' });
  assert.equal(same.files.journal()?.newer, undefined);

  await forge(lab, newer, (m) => (m['appVersion'] = '1.10.0'));
  const readable = newMac(t, { disk, key, set: newer });
  await step3(readable, { version: '1.9.0' });
  assert.deepEqual([readable.files.journal()?.step, readable.files.journal()?.newer], ['placed', '1.10.0']);

  await forge(lab, newer, (m) => (m['schemaVersion'] = Number(m['schemaVersion']) + 1));
  const mac = newMac(t, { disk, key, set: newer });
  await refused(mac, 'schema_newer');
  assert.equal(mac.files.journal()?.newer, '1.10.0', 'what Xinu Host tells the owner to get');
  // Another set, by the word of the owner: nothing of the first one stays.
  const { minEpoch = 1, startedAt = 1 } = mac.files.journal() ?? {};
  mac.files.write({ v: 1, kind: 'restore', set: older, minEpoch, startedAt, step: 'begun', newer: '1.10.0' });
  await step3(mac);
  assert.equal(mac.files.journal()?.newer, undefined);
});

test('restore.refusals: a set under the right key whose parts do not agree with each other', async (t) => {
  const { lab, newer, disk } = await twoSets(t);
  const { key } = lab;
  const path = join(disk, 'sets', newer, 'manifest.age');
  const right = readFileSync(path);
  for (const [name, change] of [
    ['schemaVersion', (m) => (m['schemaVersion'] = Number(m['schemaVersion']) - 1)],
    ['homeCommit', (m) => (m['homeCommit'] = '0'.repeat(40))],
    ['auditHead', (m) => (m['auditHead'] = { n: 7, hash: '0'.repeat(64) })],
  ] as [string, (m: Record<string, unknown>) => void][]) {
    await forge(lab, newer, change);
    await assert.rejects(
      step3(newMac(t, { disk, key, set: newer })),
      { details: { reason: 'set_damaged' } },
      name,
    );
    writeFileSync(path, right);
  }

  // Sealed, whole and of one state, but the record of what was done has been written over.
  lab.store.tx((tx) => {
    const { db } = openOf(tx);
    const hash = 'f'.repeat(64);
    db.prepare(
      `INSERT INTO audit_log (n, prev_hash, hash, kind, body, salt, body_digest, at, created_at)
       VALUES (1, ?, ?, 'policy', '{}', 's', 'not this one', 0, 0)`,
    ).run(['0'.repeat(64), hash]);
    putMeta(tx, 'audit_head', JSON.stringify({ n: 1, hash }), 0);
  });
  await lab.clock.advance(DAY);
  await lab.runner.run('nightly');
  await refused(newMac(t, { disk, key, set: lab.sets().at(-1) ?? '' }), 'set_damaged');
});

test('restore.refusals: another try needs no room for what the first one has fetched', async (t) => {
  const { lab, newer, disk } = await twoSets(t);
  const { manifest } = await lab.open(newer);
  const sizes = [...manifest.files, ...manifest.blobs].map((f) => f.size);
  const needed = sizes.reduce((a, b) => a + b, 0) + 2 * Math.max(...sizes);
  const mac = newMac(t, { disk, key: lab.key, set: newer });
  const staging = join(mac.root, 'restore', 'staging');
  /** Just enough for all of the set, less what lies there by now. The few bytes more are for what a try notes. */
  const free = (): number => {
    const files = existsSync(staging)
      ? readdirSync(staging, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
      : [];
    const used = files.map((f) => statSync(join(f.parentPath, f.name)).size).reduce((a, b) => a + b, 0);
    return DISK_FLOOR + needed + 16_384 - used;
  };
  const path = join(disk, 'blobs', `${manifest.blobs[0]?.stored ?? ''}.age`);
  const right = readFileSync(path);
  flip(path, -100);
  await refused(mac, 'files_lost', { free });
  assert.ok(DISK_FLOOR + needed - free() > 16_384, 'the rest of it has come');
  writeFileSync(path, right);
  await step3(mac, { free });
  assert.equal(mac.files.journal()?.step, 'placed');
});

test('restore.refusals: a full disk, a disk that is away, a folder with data and a damaged journal', async (t) => {
  const { lab, newer, disk } = await twoSets(t);
  const { key } = lab;
  const mac = newMac(t, { disk, key, set: newer });
  await refused(mac, 'disk_low', { free: 1024 });
  renameSync(disk, `${disk}.away`);
  await refused(mac, 'destination_missing');
  renameSync(`${disk}.away`, disk);

  // What lies there may be the only copy of what it is.
  openDataDir(mac.root);
  writeFileSync(join(mac.root, 'xinu.db'), 'the data of another day', { mode: 0o600 });
  await refused(mac, 'data_present', { kept: true });
  assert.equal(readFileSync(join(mac.root, 'xinu.db'), 'utf8'), 'the data of another day');
  rmSync(join(mac.root, 'xinu.db'));
  await step3(mac);
  const placed = readFileSync(join(mac.root, 'xinu.db'));
  await step3(mac);
  assert.ok(placed.equals(readFileSync(join(mac.root, 'xinu.db'))), 'once in place it is left alone');

  const broken = newMac(t, { disk, key, set: newer });
  writeFileSync(join(broken.root, 'restore', 'journal.json'), '{"v":1,"kind":"restore"');
  await assert.rejects(step3(broken), { details: { reason: 'journal_damaged' } });
  nothingThere(broken.root);
  const plain = new RestoreFiles(broken.root);
  rmSync(join(broken.root, 'restore', 'journal.json'));
  await step3(broken);
  assert.equal(plain.journal(), null, 'without a journal nothing is restored');
  nothingThere(broken.root);
});
