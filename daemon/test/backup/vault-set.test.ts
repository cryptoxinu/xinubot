import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { VaultEnvelope, VaultItem, VaultWrap } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { openSet } from '../support/backup-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested, says } from '../support/used-daemon.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const VALUES = ['Quill#Mast77x', 'Trout77!x', '447133'];

test('set.sealed_twice: whoever opens a set with its key reads no value in it, and what the old Mac could open by itself opens on no other', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(
    t,
    VALUES.map(() => says('Kept.')),
    { backup: { root: disk, key: JSON.stringify(key) } },
  );
  const thread = await d.thread();
  // The first came before the owner had a key, one is on "Always", and one waits for the owner's word.
  await d.ask(thread, `the wifi password is ${VALUES[0]}`);
  const owner = vaultOwner(d.phone, d.mac.vault);
  await owner.setUp();
  await d.ask(thread, `my netflix login is sam@example.com / ${VALUES[1]} ok?`);
  await d.ask(thread, `the door code of the cabin is ${VALUES[2]}`);
  const { items } = (await d.phone.call('GET', '/vault/items')) as unknown as { items: VaultItem[] };
  assert.equal(items.length, VALUES.length);
  const login = items.find((i) => i.kind === 'login')?.id ?? '';
  await owner.choose(login, 'always');

  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set] = (await rested(d)).sets;
  await d.host.port('backupService').idle();
  await d.stop();

  const opened = await openSet(t, disk, key, set?.name ?? '');
  assert.ok(opened.bytes.includes(login), 'the vault is in the set');
  for (const value of VALUES)
    for (const as of [value, Buffer.from(value).toString('base64'), Buffer.from(value).toString('base64url')])
      assert.ok(!opened.bytes.includes(as.replaceAll('=', '')), 'a value stands in the set');

  const rows = opened.db((db) =>
    db.prepare('SELECT envelope, host_wrap FROM vault_versions WHERE host_wrap IS NOT NULL').all(),
  );
  const sealed = rows.map((r) => ({
    envelope: JSON.parse(String(r['envelope'])) as VaultEnvelope,
    hostWrap: JSON.parse(String(r['host_wrap'])) as VaultWrap,
    said: [],
  }));
  assert.ok(sealed.some((s) => s.envelope.item === login));
  const { vault } = d.mac;
  const opensThere = (): string[] =>
    vault.settle({ items: sealed }).items.flatMap((i) => (i.envelope === undefined ? [] : [i.item]));
  assert.equal(opensThere().length, sealed.length, 'the Mac that made them opens them');
  vault.newMac();
  vault.ownerPub = owner.owner.pub;
  assert.deepEqual(opensThere(), []);
});
