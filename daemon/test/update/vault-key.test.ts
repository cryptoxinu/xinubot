import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { VaultItemsAnswer } from '@xinu/proto';
import { Shelf, UpdateMac, newerSchema } from '../support/update-lab.ts';
import { type VaultOwner, vaultOwner } from '../support/vault-owner.ts';

const CABIN = 'the wifi password at the cabin is quillmast7';
const HARBOUR = 'the wifi password at the harbour is sparrow95';
const UNSETTLED = { code: 'conflict', message: /This can be changed once the update has settled\./ };

/** Until this holds. The daemon is a process of its own, so there is nothing to wait for but its answer. */
async function soon(what: string, holds: () => Promise<boolean>): Promise<void> {
  const end = performance.now() + 60_000;
  while (!(await holds())) {
    if (performance.now() > end) throw new Error(`${what} did not happen`);
    await sleep(50);
  }
}

interface Lab {
  mac: UpdateMac;
  owner: VaultOwner;
  cabin: string;
}
/** A Mac on 1.0.0 whose vault is set up and holds one password. */
async function withVault(mac: UpdateMac): Promise<Lab> {
  await mac.up();
  await mac.pair();
  mac.vault = mac.daemon.helper.vault;
  const owner = vaultOwner(mac.phone, mac.vault);
  await owner.setUp();
  return { mac, owner, cabin: await kept(mac, CABIN) };
}
const itemsOf = async (mac: UpdateMac): Promise<string[]> => {
  const { items } = (await mac.phone.call('GET', '/vault/items')) as unknown as VaultItemsAnswer;
  return items.map((i) => i.id);
};
/** The owner says it, and it lies in the vault. */
async function kept(mac: UpdateMac, text: string): Promise<string> {
  const before = await itemsOf(mac);
  await mac.write(text);
  const [item, ...more] = (await itemsOf(mac)).filter((id) => !before.includes(id));
  assert.ok(item !== undefined && more.length === 0);
  return item;
}
/** The phone opens this item, once it is sealed for the owner. */
async function opens({ mac, owner }: Lab, item: string, value: string): Promise<void> {
  await soon('the item closed for the owner', () =>
    owner.open(item).then(
      () => true,
      () => false,
    ),
  );
  assert.equal((await owner.open(item))['password'], value, mac.placed.version);
}
/** The rows and Xinu Host speak of one key, and what is said from now on is sealed for it too. */
async function isWhole(lab: Lab): Promise<void> {
  await soon('one key', async () => {
    const { ownerPub, heard } = await lab.owner.keys();
    return ownerPub !== undefined && ownerPub === heard.ownerPub;
  });
  await opens(lab, lab.cabin, 'quillmast7');
  await opens(lab, await kept(lab.mac, HARBOUR), 'sparrow95');
}

/** Signs 2.0.0, whose database the build before cannot read, and leaves it at work on its trial. */
async function onTrial(mac: UpdateMac): Promise<void> {
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.takes();
  await mac.up();
  await mac.rests('trial');
}
async function goesBack(mac: UpdateMac): Promise<void> {
  const { previous } = await mac.status();
  assert.ok(previous?.dataFrom !== undefined);
  await mac.goBack(previous);
  await mac.hostGoesOn();
  mac.phone.epoch = Number((await mac.daemon.helper.call('daemon.status', {})).epoch);
  await mac.rests('went_back');
}
/** A device that was removed, and had the key that the vault still has. */
async function withLostDevice(mac: UpdateMac): Promise<void> {
  await mac.down();
  mac.change(
    `INSERT INTO vault_keys (recipient, key_id, vault_pub, wrap, proof, owner_pub, generation, state, created_at, revoked_at)
     SELECT 'dev_gone', key_id, vault_pub, '', proof, owner_pub, generation, 'revoked', created_at, created_at
     FROM vault_keys WHERE recipient <> 'recovery'`,
  );
  await mac.up();
}
async function lab(t: Parameters<typeof newerSchema>[0]): Promise<Lab> {
  const mac = new UpdateMac(t, await Shelf.open(t));
  mac.builds.set('2.0.0', await newerSchema(t, '2.0.0'));
  return withVault(mac);
}

test("R-542: the vault's key is not changed while an update is on trial, so after the way back the vault opens and takes new things", async (t) => {
  const x = await lab(t);
  const { mac, owner } = x;
  assert.equal((await owner.keys()).afterUpdate, undefined);
  await onTrial(mac);
  assert.equal((await owner.keys()).afterUpdate, true, 'the app hears it before it asks for a face');
  await assert.rejects(owner.rekey(), UNSETTLED);
  assert.equal(mac.daemon.helper.vault.ownerPub, owner.owner.pub);
  await goesBack(mac);
  await isWhole(x);
});

test("R-542: once the update has settled the vault's key is changed again, and nothing leads back to data that does not know it", async (t) => {
  const x = await lab(t);
  const { mac, owner } = x;
  await onTrial(mac);
  await assert.rejects(owner.rekey(), UNSETTLED);
  await mac.rowIs('ok');
  mac.good();
  assert.ok((await mac.rests('good')).previous?.dataFrom !== undefined);
  await mac.settled();

  const next = await owner.rekey();
  assert.equal(mac.daemon.helper.vault.ownerPub, next.pub);
  assert.equal((await mac.status()).previous, undefined);
  assert.match(await mac.told('update_new_key'), /can no longer go back/);
  await isWhole(x);
  await mac.down();
  assert.deepEqual(mac.left(), []);
});

test('R-542: a removed device still has the key, so that change goes through in the trial, and going back is no longer offered', async (t) => {
  const x = await lab(t);
  const { mac, owner } = x;
  await withLostDevice(mac);
  await onTrial(mac);
  const { previous } = await mac.status();
  assert.ok(previous?.dataFrom !== undefined);
  assert.equal((await owner.keys()).afterUpdate, undefined);
  const next = await owner.rekey();
  assert.equal(mac.daemon.helper.vault.ownerPub, next.pub);

  const s = await mac.status();
  assert.deepEqual([s.previous, s.noPrevious], [undefined, 'vault_key']);
  await assert.rejects(mac.goBack(previous), { code: 'not_found' });
  assert.match(await mac.told('update_new_key'), /can no longer go back/);
  await mac.rowIs('ok');
  mac.good();
  const good = await mac.rests('good');
  assert.deepEqual([good.previous, good.noPrevious], [undefined, undefined]);
  await mac.settled();
  await isWhole(x);
  await mac.down();
  assert.deepEqual(mac.left(), []);
});

test('R-542: when the new build falls after such a change, the older data comes back with the former key, and the owner changes it once more', async (t) => {
  const x = await lab(t);
  const { mac, owner } = x;
  await withLostDevice(mac);
  await onTrial(mac);
  await owner.rekey();
  mac.daemon.child.kill('SIGKILL');
  await mac.daemon.ended;
  await mac.returns();
  assert.equal((await mac.status()).state?.state, 'waits_for_owner');
  await assert.rejects(owner.rekey());
  await goesBack(mac);
  assert.match(await mac.told('update_old_key'), /Change the key once more/);
  await owner.rekey();
  await isWhole(x);
});

test('R-542: a change that still waited for its answer when the copy was made is finished on what comes back', async (t) => {
  const x = await lab(t);
  const { mac, owner } = x;
  const { vault } = mac.daemon.helper;
  const [rekey, keys] = [vault.rekey.bind(vault), vault.keys.bind(vault)];
  const next = await owner.prepareRekey();
  // Xinu Host has the new key, and neither this answer nor a later one arrives before the copy is made.
  vault.rekey = (s) => {
    rekey(s);
    throw new Error('the answer is lost');
  };
  vault.keys = () => {
    throw new Error('the answer is lost');
  };
  const authority = mac.phone.own(next.body) as never;
  await assert.rejects(mac.phone.change('POST', '/vault/rekey', { authority }));
  const { entry } = mac.shelf.put('2.0.0');
  await mac.offered('2.0.0');
  await mac.sign(entry);
  await mac.takes();
  Object.assign(vault, { rekey, keys });
  await mac.up();
  await mac.rests('trial');
  await goesBack(mac);
  await isWhole(x);
  assert.equal((await owner.held()).pub, next.owner.pub);
});
