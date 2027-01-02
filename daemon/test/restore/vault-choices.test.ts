import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, NoticeCard, VaultForgetAnswer, VaultItem } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { STALE_MS } from '../../src/backup/retention.ts';
import { readSetName } from '../../src/backup/set.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { onNewMac, pairAgain, rested, resume, says } from '../support/used-daemon.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

type Shown = Pick<VaultItem, 'id' | 'choice' | 'title'>;
interface List {
  items: Shown[];
  opens: boolean;
  setUp: boolean;
  host?: string;
  wereAlways?: string[];
}
const listed = async (d: WholeDaemon['phone']): Promise<List> =>
  (await d.call('GET', '/vault/items')) as unknown as List;
const card = (d: WholeDaemon): (NoticeCard & { state: string })[] =>
  d
    .rows("SELECT body, state FROM cards WHERE json_extract(body, '$.code') = 'vault_were_always'")
    .map((c) => ({ ...(JSON.parse(String(c['body'])) as NoticeCard), state: String(c['state']) }));

test('daemon.vault_restore: on another Mac nothing is released without the device, one card names what was on "Always", and one signature each turns it on again', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const was = await wholeDaemon(
    t,
    Array.from({ length: 5 }, () => says('Kept.')),
    {
      backup: { root: disk, key: JSON.stringify(key) },
    },
  );
  const old = vaultOwner(was.phone, was.mac.vault);
  await old.setUp();
  const lost = await was.clients.device('phone').pair(was.host.port('pairing').begin().qr);
  const chip = new PairOfKeys();
  const { deviceId: forDevice, ...wrap } = old.owner.letIn(lost.id, chip.pub);
  const authority = was.phone.own({ kind: 'vault_device', ownerPub: old.owner.pub, forDevice, ...wrap });
  await was.phone.change('POST', '/vault/device', { authority: authority as unknown as JsonObject });

  const thread = await was.thread();
  await was.ask(thread, 'the wifi password is Quill#Mast77x');
  await was.ask(thread, 'my netflix login is sam@example.com / Trout77!x ok?');
  await was.ask(thread, 'the door code of the cabin is 447133');
  const [one, two, three] = (await listed(was.phone)).items.map((i) => i.id);
  assert.ok(one !== undefined && two !== undefined && three !== undefined);
  await was.ask(thread, 'the code of the safe is 905518');
  const four = (await listed(was.phone)).items.find((i) => ![one, two, three].includes(i.id))?.id;
  assert.ok(four !== undefined);
  for (const item of [one, two]) await old.choose(item, 'always');
  assert.equal(was.mac.vault.chosen.get(one)?.choice, 'always');
  const [stale] = was.rows(
    'SELECT choice_body AS body, choice_key_id AS keyId, choice_signature AS signature FROM vault_items WHERE id = ?',
    one,
  );
  await was.phone.change('POST', `/devices/${lost.id}/revoke`);

  await was.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(was)).sets.map((s) => s.name);
  await was.host.port('backupService').idle();

  // Rule 34: what is removed names the backups that still hold it, and one that came after them names none.
  const forget = async (words: string): Promise<VaultForgetAnswer> => {
    const known = new Set((await listed(was.phone)).items.map((i) => i.id));
    if (words !== '') await was.ask(thread, words);
    const item = words === '' ? four : (await listed(was.phone)).items.find((i) => !known.has(i.id))?.id;
    return (await was.phone.change('POST', `/vault/items/${item}/forget`)) as unknown as VaultForgetAnswer;
  };
  const from = Date.now();
  const { backups } = await forget('');
  assert.deepEqual(backups?.sets, [readSetName(set)?.at]);
  assert.ok(backups.goBy >= from + STALE_MS && backups.goBy <= Date.now() + STALE_MS);
  // The name of a set has its time to the second.
  was.later(2000);
  assert.equal((await forget('the garage code is 771204')).backups, undefined);
  await was.host.port('backupService').idle();
  await was.stop();

  const d = await onNewMac(t, newMac(t, { disk, key, set }), []);
  const { vault } = d.mac;
  // Every item is there, and this Mac has a way into none of them.
  assert.deepEqual(d.rows('SELECT 1 FROM vault_versions WHERE host_wrap IS NOT NULL'), []);
  const [its] = card(d);
  assert.equal(card(d).length, 1);
  assert.deepEqual(its?.opens, { place: 'vault_turn_on' });
  assert.deepEqual(its?.chips?.map((c) => c.item).toSorted(), [one, two].toSorted());

  const phone = await pairAgain(d, was.phone);
  await resume(phone);
  // Under its new id nothing is sealed for it yet, and it is told so.
  const shut = await listed(phone);
  assert.deepEqual([shut.opens, shut.setUp], [false, true]);
  await assert.rejects(vaultOwner(phone, vault, old).giveKey(), { code: 'needs_device' });
  // As if the paper key had let it in: a wrap is for one device and for the approval key that it has now (VR-9), and
  // pairing again makes a new one.
  const letIn = (approvalKey: string | undefined): void => {
    d.host.store.tx((tx) =>
      tx
        .prepare('UPDATE vault_keys SET recipient = ?1, approval_key = ?2 WHERE recipient IN (?1, ?3)')
        .run([phone.id, approvalKey ?? '', was.phone.id]),
    );
  };
  letIn(was.phone.approve?.keyId);
  assert.equal((await listed(phone)).opens, false, 'the wrap of its former approval key counts for nothing');
  letIn(phone.approve?.keyId);
  const owner = vaultOwner(phone, vault, old);
  const before = await listed(phone);
  assert.deepEqual(
    before.items.map((i) => i.choice),
    ['ask', 'ask', 'ask'],
  );
  assert.deepEqual([before.opens, before.setUp, before.host], [true, true, 'none']);
  assert.deepEqual(before.wereAlways?.toSorted(), [one, two].toSorted());
  for (const id of [one, two, three]) assert.notEqual(vault.chosen.get(id)?.choice, 'always');
  // Who was revoked before the set opens nothing after it either.
  const [gone] = d.rows('SELECT wrap, state FROM vault_keys WHERE recipient = ?', lost.id);
  assert.deepEqual({ ...gone }, { wrap: '', state: 'revoked' });

  // The signature that the owner gave the old Mac is worth nothing here.
  await assert.rejects(
    phone.change('POST', `/vault/items/${one}/choice`, { authority: { ...stale } as JsonObject }),
  );
  assert.equal((await listed(phone)).items.find((i) => i.id === one)?.choice, 'ask');

  await owner.giveKey();
  assert.equal((await listed(phone)).host, 'same');
  await owner.choose(one, 'always');
  assert.deepEqual((await listed(phone)).wereAlways, [two]);
  await owner.choose(two, 'always');
  const after = await listed(phone);
  assert.deepEqual(
    after.items
      .filter((i) => i.choice === 'always')
      .map((i) => i.id)
      .toSorted(),
    [one, two].toSorted(),
  );
  assert.equal(after.wereAlways, undefined);
  assert.equal(card(d)[0]?.state, 'resolved');
  assert.notEqual(
    d.rows('SELECT host_wrap FROM vault_versions WHERE item_id = ?', two)[0]?.['host_wrap'],
    null,
  );
  assert.equal((await owner.open(three))['password'], 'Quill#Mast77x');
});
