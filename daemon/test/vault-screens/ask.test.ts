import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { PairOfKeys } from '../support/vault-keys.ts';
import { vaultLab } from '../support/vault-lab.ts';
import { askOf, vaultOwner } from '../support/vault-owner.ts';

const WIFI = 'the wifi password at the cabin is quillmast7';
const asJson = (v: object): JsonObject => v as JsonObject;

test('ask.other_device: a new Mac asks, the phone hears its key from Xinu Host and lets it in', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  await x.say(x.g.thread(), WIFI);
  const [item] = x.items();
  const mac = await x.add('mac');
  const its = vaultOwner(mac, x.mac.vault, { owner: x.owner, chip: new PairOfKeys() });
  x.mac.vault.signPubOf = (id) => [x.phone, mac].find((d) => d.id === id)?.sign.publicKey;
  assert.deepEqual(await its.ask(), { opens: false });
  // Both see that it waits, and the owner's phone is not shut out by it.
  for (const d of [x.phone, mac]) assert.deepEqual((await d.call('GET', '/vault/items'))['asks'], [mac.id]);
  assert.equal((await x.phone.call('GET', '/vault/items'))['opens'], true);

  const { heard, holders } = await x.keys();
  assert.deepEqual(heard.devices, [{ deviceId: mac.id, vaultPub: its.chip.pub }]);
  assert.deepEqual(
    holders.map((h) => h.recipient),
    [x.phone.id],
  );
  const { deviceId: forDevice, ...wrap } = (await x.held()).letIn(mac.id, its.chip.pub);
  const body = { kind: 'vault_device' as const, ownerPub: x.owner.pub, forDevice, ...wrap };
  await x.phone.change('POST', '/vault/device', { authority: asJson(x.phone.own(body)) });
  assert.equal((await its.open(item?.id ?? ''))['password'], 'quillmast7');
  assert.equal((await mac.call('GET', '/vault/items'))['asks'], undefined);
  assert.deepEqual(await its.ask(), { opens: true });
});

test('ask.forged: only the device itself asks for itself, and Xinu Host names none that it does not know', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  const chip = new PairOfKeys();
  const post = (ask: object): Promise<JsonObject> => mac.change('POST', '/vault/ask', { ask: asJson(ask) });
  await assert.rejects(post(askOf(x.phone, chip)), { code: 'invalid_argument' });
  const its = askOf(mac, chip);
  await assert.rejects(post({ ...its, signature: newKey().sign(its.body) }), { code: 'bad_signature' });
  await assert.rejects(post(askOf(mac, { pub: 'AAAA' } as PairOfKeys)), { code: 'invalid_argument' });
  assert.deepEqual(x.g.rows('SELECT * FROM vault_asks'), []);

  // Whatever the daemon wrote down, Xinu Host checks with the key from the pairing.
  await post(its);
  const other = askOf(mac, new PairOfKeys());
  x.g.host.store.tx((tx) =>
    tx.prepare('UPDATE vault_asks SET ask = ?').run([JSON.stringify({ ...its, body: other.body })]),
  );
  x.mac.vault.signPubOf = (id) => (id === mac.id ? mac.sign.publicKey : undefined);
  assert.deepEqual((await x.keys()).heard.devices, []);
  // A device that is revoked asks for nothing any more.
  await x.phone.change('POST', `/devices/${mac.id}/revoke`);
  assert.deepEqual(x.g.rows('SELECT * FROM vault_asks'), []);
});

test('restore.paper_only: with no device left the key that was typed from paper lets one device in, once', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  await x.say(x.g.thread(), WIFI);
  const [item] = x.items();
  const next = await x.add('mac');
  await next.change('POST', `/devices/${x.phone.id}/revoke`);
  const { vault } = x.mac;
  const its = vaultOwner(next, vault, { owner: x.owner, chip: new PairOfKeys() });
  assert.deepEqual(await its.ask(), { opens: false });
  assert.equal((await next.call('GET', '/vault/items'))['opens'], false, 'nobody has typed it');

  vault.opened = x.owner;
  await its.ask();
  assert.equal((await next.call('GET', '/vault/items'))['opens'], true);
  assert.equal((await its.open(item?.id ?? ''))['password'], 'quillmast7');
  assert.equal(vault.opened, null);
  const third = await x.add('phone');
  assert.deepEqual(await vaultOwner(third, vault, { owner: x.owner, chip: new PairOfKeys() }).ask(), {
    opens: false,
  });
  assert.equal((await third.call('GET', '/vault/items'))['opens'], false);
});
