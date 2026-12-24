import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import { openBytes, sealBytes, withTag } from '../../src/backup/seal.ts';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { connectHelper } from '../../src/helper/host-ports.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { placeRestore } from '../../src/restore/place.ts';
import { openDataDir } from '../../src/store/datadir.ts';
import { type BackupLab, backupLab, plainFiles } from '../support/backup-lab.ts';
import { FakeHelper } from '../support/fake-helper.ts';
import { type NewMac, newMac } from '../support/new-mac.ts';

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

/** Step 3 of a start on a new Mac, as the daemon does it. */
async function step3(mac: NewMac, o: { free?: number } = {}): Promise<void> {
  const helper = new FakeHelper({ fixtures: {}, secrets: mac.secrets, backup: mac.backup });
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor: new PatternRedactor() });
  const { client } = await connectHelper({ transport: helper.transport, clock: systemClock, log });
  openDataDir(mac.root);
  try {
    const { free } = o;
    await placeRestore(client, mac.root, free === undefined ? {} : { free: () => Promise.resolve(free) });
  } finally {
    client.close();
  }
}
const nothingThere = (root: string): void => {
  assert.equal(existsSync(join(root, 'xinu.db')), false);
  for (const folder of ['blobs', 'home', 'ledger'])
    assert.deepEqual(existsSync(join(root, folder)) ? readdirSync(join(root, folder)) : [], [], folder);
};

/** Refused with this reason, noted in the journal, and with nothing in place. */
async function refused(mac: NewMac, reason: string, o: { free?: number; kept?: true } = {}): Promise<void> {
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
function flip(path: string, at: number): void {
  const bytes = readFileSync(path);
  bytes[at < 0 ? bytes.length + at : at] = (bytes.at(at) ?? 0) ^ 1;
  writeFileSync(path, bytes);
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
  await refused(mac, 'set_damaged');
  rmSync(path);
  await refused(mac, 'blob_missing');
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
