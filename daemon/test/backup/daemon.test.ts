import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { BackupStatus } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { openSet, plainFiles, setsIn } from '../support/backup-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

async function withDisk(t: TestContext) {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(t, [{ events: [{ text: 'It is noted.' }, { stop: 'end' }] }], {
    backup: { root: disk, key: JSON.stringify(key) },
  });
  return { d, disk, key };
}
const status = (d: WholeDaemon): Promise<BackupStatus> =>
  d.phone.call('GET', '/backup') as unknown as Promise<BackupStatus>;
/** One question at a time, so that the waiting does not slow down what it waits for. */
async function rested(d: WholeDaemon): Promise<BackupStatus> {
  const limit = performance.now() + 120_000;
  for (;;) {
    const last = await status(d);
    if (last.state !== 'running') return last;
    assert.ok(performance.now() < limit, `the backup does not rest: ${JSON.stringify(last)}`);
    await setTimeout(20);
  }
}

test('the whole daemon: a message, a backup from the phone, and a set that holds what was said', async (t) => {
  const { d, disk, key } = await withDisk(t);
  const { fingerprint } = key;
  assert.equal((await status(d)).state, 'not_configured');
  await assert.rejects(
    d.phone.change('POST', '/backup/run', {}),
    'without a place there is nothing to start',
  );
  // What the owner does in Xinu Host after typing the three groups back.
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint });
  assert.equal((await rested(d)).state, 'ok');
  assert.equal(setsIn(disk).length, 1);

  const thread = await d.thread();
  await d.ask(thread, 'remember the word marzipan');
  assert.deepEqual(await d.phone.change('POST', '/backup/run', {}), { started: true });
  await rested(d);
  const last = await status(d);
  assert.equal(last.sets.length, 1, 'of one day the newest stays');
  const set = await openSet(t, disk, key, String(last.sets[0]?.name));
  assert.ok(set.bytes.includes('marzipan') && set.bytes.includes('It is noted.'));
  assert.deepEqual(plainFiles(d.root), []);
  const { checks } = (await d.phone.change('POST', '/backup/test', { mode: 'verify' })) as unknown as {
    checks: { name: string; ok: boolean }[];
  };
  assert.ok(checks.length >= 4 && checks.every((c) => c.ok));

  // What only Xinu Host may ask.
  const kept = { set: set.manifest.set, keep: true };
  assert.deepEqual(await d.mac.call('daemon.backup_keep', kept), { ok: true });
  assert.equal((await d.mac.call('daemon.backup_status', {})).sets[0]?.kept, true);
  const { items } = await d.mac.call('daemon.loss_list', {});
  assert.deepEqual(new Set(items.map((i) => i.kind)), new Set(['provider', 'device']));
  assert.ok(!d.lines.join('').includes(JSON.stringify(key)) && !d.lines.join('').includes(key.macKey));

  // A changed byte is found by the same route.
  const path = join(disk, 'sets', set.manifest.set, 'manifest.age');
  const bytes = readFileSync(path);
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
  writeFileSync(path, bytes);
  const again = (await d.phone.change('POST', '/backup/test', { mode: 'verify', set: set.manifest.set })) as {
    checks: { ok: boolean }[];
  };
  assert.deepEqual(
    again.checks.map((c) => c.ok),
    [false],
  );
});

test('the whole daemon: a disk that is pulled out, and a key that Xinu Host does not have', async (t) => {
  const { d, disk, key } = await withDisk(t);
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  const files = readdirSync(join(disk, 'sets'));
  rmSync(disk, { recursive: true });
  await d.phone.change('POST', '/backup/run', {});
  const s = await rested(d);
  assert.deepEqual([s.state, s.destination], ['destination_missing', 'destination_missing']);
  assert.equal(s.sets.length, files.length, 'what is known of the sets stays');
  mkdirSync(disk);
  d.mac.secrets.delete('backup.key');
  await d.phone.change('POST', '/backup/run', {});
  assert.equal((await rested(d)).state, 'failed');
  assert.deepEqual(readdirSync(disk), []);
  // The daemon goes on with everything else.
  assert.ok(await d.thread());
});
