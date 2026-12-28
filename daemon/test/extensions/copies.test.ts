import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { makeSnapshot } from '../../src/update/snapshot.ts';
import { newMac } from '../support/new-mac.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { tempRoot } from '../support/temp-store.ts';
import { pairAgain, rested } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { TWO, installed, lab, shown } from './support.ts';

/** What was handed over for each plug-in, as the row and its file say it: where it came from. */
const cameFrom = (d: WholeDaemon): unknown[] =>
  d
    .rows(
      `SELECT i.id, i.source_blob AS sha, b.refs FROM imports i JOIN blobs b ON b.sha256 = i.source_blob
       WHERE i.kind = 'extension'`,
    )
    .map(({ id, sha, refs }) => {
      const file = readFileSync(join(dataDir(d.root).blobs, String(sha)), 'utf8');
      const { input } = JSON.parse(file) as { input: unknown };
      return { id, refs, input };
    });
/** The plug-in is off until its next signature, and it is known where it came from. */
async function isKnown(d: WholeDaemon, was: unknown[]): Promise<void> {
  assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  assert.deepEqual(cameFrom(d), was, 'nobody knows any more where it came from');
  assert.equal((await shown(d)).length, 1);
}

test('plugin.copies: a backup keeps where an installed plug-in came from, and a restore brings that back', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const backup = { root: disk, key: JSON.stringify(key) };
  const x = await lab(t, [], { backup });
  await installed(x, 'garden', TWO);
  const was = cameFrom(x.d);
  assert.equal(was.length, 1);
  await x.d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set] = (await rested(x.d)).sets;
  await x.d.host.port('backupService').idle();
  await x.d.stop();

  const mac = newMac(t, { disk, key, set: set?.name ?? assert.fail('there is no set') });
  const d = await wholeDaemon(t, [], {
    ...{ backup, swap: onOneDisk, again: { root: mac.root, secrets: mac.secrets } },
  });
  Object.assign(d, { phone: await pairAgain(d, x.d.phone) });
  await isKnown(d, was);
});

test('plugin.copies: the copy before an update keeps where an installed plug-in came from, and the way back brings that back', async (t) => {
  const x = await lab(t);
  const { d } = x;
  await installed(x, 'garden', TWO);
  const was = cameFrom(d);
  assert.equal(was.length, 1);
  await makeSnapshot({
    ...{ root: d.root, blobs: dataDir(d.root).blobs, store: d.store, now: Date.now() },
    ...{ version: '1.0.0', history: (commit) => d.host.port('homeRepo').exportAt(commit) },
  });
  await d.stop();

  const back = { v: 1, kind: 'rollback', set: 'before 2.0.0', minEpoch: 2, startedAt: 5 } as const;
  new RestoreFiles(d.root).write({ ...back, step: 'begun', accounts: [] });
  const after = await wholeDaemon(t, [], {
    ...{ swap: onOneDisk, again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) } },
  });
  const { sign, approve, id, daemonPub } = d.phone;
  Object.assign(after.phone, { sign, approve, id, daemonPub });
  await after.phone.snapshot();
  await isKnown(after, was);
});
