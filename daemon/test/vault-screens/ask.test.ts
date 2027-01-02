import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, VaultEnvelope } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { textOf } from '../support/fake-vault.ts';
import { isTheirs } from '../support/newcomers.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';
import { askOf, vaultOwner } from '../support/vault-owner.ts';

const WIFI = 'the wifi password at the cabin is quillmast7';
const wrapOfPaper = (x: VaultLab): unknown =>
  x.g.rows("SELECT wrap FROM vault_keys WHERE recipient = 'recovery'")[0]?.['wrap'];
/** What every device was told of who opens the vault. */
const told = (x: VaultLab): unknown[] =>
  x.g.rows("SELECT payload FROM events WHERE type = 'vault.openers' ORDER BY seq").map((r) => {
    const { change } = JSON.parse(String(r['payload'])) as { change: string };
    return change;
  });
const asJson = (v: object): JsonObject => v as JsonObject;

test('ask.other_device: a new Mac asks, the phone hears its key from Xinu Host and lets it in', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  await x.say(x.g.thread(), WIFI);
  const [item] = x.items();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const its = vaultOwner(mac, x.mac.vault, { owner: x.owner, chip: new PairOfKeys() });
  x.mac.vault.signPubOf = (id) => [x.phone, mac].find((d) => d.id === id)?.sign.publicKey;
  assert.deepEqual(told(x), ['new_key']);
  assert.deepEqual(await its.ask(), { opens: false });
  assert.deepEqual(await its.ask(), { opens: false });
  assert.deepEqual(told(x), ['new_key', 'asked'], 'the phone hears of it, and once');
  // Both see that it waits, and the owner's phone is not shut out by it.
  for (const d of [x.phone, mac]) assert.deepEqual((await d.call('GET', '/vault/items'))['asks'], [mac.id]);
  assert.equal((await x.phone.call('GET', '/vault/items'))['opens'], true);

  const { heard, holders } = await x.keys();
  assert.deepEqual(heard.devices, [{ deviceId: mac.id, vaultPub: its.chip.pub }]);
  assert.deepEqual(
    holders.map((h) => h.recipient),
    [x.phone.id, 'recovery'],
  );
  const { deviceId: forDevice, ...wrap } = (await x.held()).letIn(mac.id, its.chip.pub);
  const body = { kind: 'vault_device' as const, ownerPub: x.owner.pub, forDevice, ...wrap };
  await x.phone.change('POST', '/vault/device', { authority: asJson(x.phone.own(body)) });
  assert.deepEqual(told(x), ['new_key', 'asked', 'let_in'], 'the Mac hears that it may');
  assert.equal((await its.open(item?.id ?? ''))['password'], 'quillmast7');
  assert.equal((await mac.call('GET', '/vault/items'))['asks'], undefined);
  assert.deepEqual(await its.ask(), { opens: true });
  await x.phone.change('POST', `/devices/${mac.id}/revoke`);
  assert.deepEqual(told(x), ['new_key', 'asked', 'let_in', 'left']);
});

test('ask.forged: only the device itself asks for itself, and Xinu Host names none that it does not know', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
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
  const { vault } = x.mac;
  const list = async (d = x.phone): Promise<JsonObject> => d.call('GET', '/vault/items');
  await x.keys();
  assert.equal((await list())['paper'], 'none');
  await x.setUp();
  assert.equal((await list())['paper'], 'ready');
  const paper = await x.newPaper();
  assert.equal((await list())['paper'], 'waits');
  await x.letPaperIn();
  assert.equal((await list())['paper'], 'ready');
  await x.say(x.g.thread(), WIFI);
  const [item] = x.items();

  const next = await x.add('mac');
  await isTheirs(x, next);
  await next.change('POST', `/devices/${x.phone.id}/revoke`);
  const its = vaultOwner(next, vault, { owner: x.owner, chip: new PairOfKeys() });
  assert.deepEqual(await its.ask(), { opens: false });
  assert.equal((await list(next))['opens'], false, 'nobody has typed it');
  // The paper opens it still, so what comes now is sealed for the owner and is not lost.
  await next.send(x.g.thread(), 'the door code of the shed is 447133');
  assert.ok(x.items().every((i) => i.state === 'in_force'));

  // Xinu Host tells the daemon that the key was typed, and the device that waits is let in.
  assert.deepEqual(await x.mac.call('daemon.vault_paper', {}), {
    ownerPub: x.owner.pub,
    wrap: wrapOfPaper(x),
  });
  vault.paper = paper;
  assert.deepEqual(await x.mac.call('daemon.vault_opened', {}), { ok: true });
  assert.deepEqual(told(x), ['new_key', 'let_in', 'left', 'asked', 'let_in']);
  assert.equal((await list(next))['opens'], true);
  assert.equal((await its.open(item?.id ?? ''))['password'], 'quillmast7');
  assert.equal(vault.paper, null);
  const third = await x.add('phone');
  await vaultOwner(third, vault, { owner: x.owner, chip: new PairOfKeys() }).ask();
  assert.equal((await list(third))['opens'], false);
});

test('restore.paper_only: what no device had yet comes back on another Mac with the paper key', async (t) => {
  const x = await vaultLab(t);
  const { vault } = x.mac;
  assert.deepEqual(await x.mac.call('daemon.vault_paper', {}), {});
  const paper = new PairOfKeys();
  vault.recoveryPub = paper.pub;
  await x.say(x.g.thread(), WIFI);
  x.mac.vault.newMac();
  await x.setUp();
  const states = (): string[] => x.items().map((i) => i.state);
  assert.deepEqual(states(), ['provisional']);
  vault.paper = paper;
  await x.mac.call('daemon.vault_opened', {});
  assert.deepEqual(states(), ['in_force']);
  assert.equal((await x.open(x.items()[0]?.id ?? ''))['password'], 'quillmast7');
});

test('restore.paper_replaced: once only a paper key that was replaced opens the vault, a new secret waits for the new one', async (t) => {
  const x = await vaultLab(t);
  const { vault } = x.mac;
  await x.setUp();
  const [old, fresh] = [new PairOfKeys(), new PairOfKeys()];
  vault.recoveryPub = old.pub;
  await x.letPaperIn();
  const next = await x.add('mac');
  await isTheirs(x, next);
  await next.change('POST', `/devices/${x.phone.id}/revoke`);
  // Nobody told the daemon that there is another paper key now.
  vault.recoveryPub = fresh.pub;
  await next.send(x.g.thread(), WIFI);
  assert.deepEqual(
    x.items().map((i) => i.state),
    ['provisional'],
  );
  await x.g.host.port('vault').settle();
  const [item] = x.items();
  assert.ok(item !== undefined);
  assert.equal(item.state, 'provisional');
  assert.equal(item.fields()['password'], 'quillmast7', 'this Mac still opens it');
  const [row] = x.g.rows('SELECT envelope FROM vault_versions');
  const { recovery } = JSON.parse(String(row?.['envelope'])) as VaultEnvelope;
  assert.doesNotThrow(() => fresh.open(textOf(recovery)), 'and so does the new paper key');
  assert.equal((await next.call('GET', '/vault/items'))['paper'], 'waits');
});

test('keys.set_up_again: a device that is not let in hears so, and not that all is well', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  await x.setUp();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const its = vaultOwner(mac, x.mac.vault, { owner: x.owner, chip: new PairOfKeys() });
  await assert.rejects(its.setUp(), { code: 'needs_device' });
  assert.equal((await mac.call('GET', '/vault/items'))['opens'], false);
  // The phone has another key in its chip now, which nothing is sealed for.
  const other = vaultOwner(x.phone, x.mac.vault, { owner: x.owner, chip: new PairOfKeys() });
  await assert.rejects(other.setUp(), { code: 'needs_device' });
});
