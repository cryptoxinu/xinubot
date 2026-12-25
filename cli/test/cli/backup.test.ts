import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { deriveBundle } from '../../../daemon/src/backup/recovery-key.ts';
import { setsIn } from '../../../daemon/test/support/backup-lab.ts';
import { tempRoot } from '../../../daemon/test/support/temp-store.ts';
import { rested } from '../../../daemon/test/support/used-daemon.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { Xinu } from '../support/xinu.ts';

async function withDisk(t: TestContext) {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(t, [], { backup: { root: disk, key: JSON.stringify(key) } });
  const xinu = new Xinu(t);
  await xinu.pair(d.host.port('pairing').begin().qr);
  return { d, disk, key, xinu };
}

test('cli.backup: makes a backup, checks it, tries it, and says what is not good', async (t) => {
  const { d, disk, key, xinu } = await withDisk(t);
  const none = await xinu.run(['backup', 'status']);
  assert.equal(none.exit, 1);
  assert.match(none.out, /not_configured, no place is chosen yet/);
  assert.equal((await xinu.run(['backup', 'run'])).exit, 1);

  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  await d.host.port('backupService').idle();
  const made = await xinu.run(['backup', 'run']);
  assert.equal(made.exit, 0, made.err);
  const [set = ''] = setsIn(disk);
  assert.ok(made.out.includes(set));
  const tried = await xinu.run(['restore', 'test']);
  assert.equal(tried.exit, 0, tried.err);

  const good = [];
  for (const command of [
    'backup status',
    `backup verify ${set}`,
    'restore status',
    `restore inspect ${disk}`,
  ])
    good.push(await xinu.run(command.split(' ')));
  assert.deepEqual(
    good.map((g) => [g.exit, g.err]),
    good.map(() => [0, '']),
  );
  const said = good.map((g) => g.out).join('\n');
  for (const words of [
    'backup: ok',
    'manifest',
    'nothing is being restored',
    'the last one passed',
    key.fingerprint,
    set,
  ])
    assert.ok(said.includes(words), `${words} is not in ${said}`);
  assert.ok(!said.includes(key.macKey) && !said.includes(key.ageIdentity));

  // A file that is damaged on this Mac: the backup is made, and says so.
  const lost = Buffer.from('the harbour');
  await d.phone.raw('POST', '/blobs', new Uint8Array(lost), { headers: { 'content-type': 'text/plain' } });
  const file = { type: 'attachment', blob: sha256Hex(lost), name: 'a.txt', mediaType: 'text/plain' };
  const blocks = [{ ...file, size: lost.length, inputKind: 'attached' }] as unknown as Json;
  await d.phone.change('POST', `/threads/${await d.thread()}/messages`, { blocks });
  rmSync(join(d.root, 'blobs', sha256Hex(lost)));
  const without = await xinu.run(['backup', 'run']);
  assert.equal(without.exit, 0, without.err);
  assert.match(without.out, /done: .*, but something in it or on this Mac is damaged/);
  const lacks = await xinu.run(['backup', 'status']);
  assert.equal(lacks.exit, 1);
  assert.match(lacks.out, /damaged files that no backup has: 1/);

  // One byte.
  const path = join(disk, 'sets', setsIn(disk).at(-1) ?? '', 'manifest.age');
  const bytes = readFileSync(path);
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;
  writeFileSync(path, bytes);
  const [broken, untested] = [await xinu.run(['backup', 'verify']), await xinu.run(['restore', 'test'])];
  assert.deepEqual([broken.exit, untested.exit], [1, 1], broken.out + untested.out);
  const after = await xinu.run(['restore', 'status']);
  assert.equal(after.exit, 1);
  assert.match(after.out, /the last one failed/);
});

test('cli.backup: a wrong command names the right one, and a folder of something else is no backup', async (t) => {
  const xinu = new Xinu(t);
  const all = await Promise.all([
    xinu.run(['backup']),
    xinu.run(['backup', 'verify', 'one', 'two']),
    xinu.run(['restore', 'inspect']),
    xinu.run(['restore', 'inspect', xinu.home]),
    xinu.run(['restore', 'start']),
  ]);
  assert.deepEqual(
    all.map((e) => e.exit),
    [2, 2, 2, 1, 2],
  );
  assert.match(all[1].err, /xinu backup verify \[set\]/);
  assert.match(all[3].err, /no backups of Xinu Bot/);
});
