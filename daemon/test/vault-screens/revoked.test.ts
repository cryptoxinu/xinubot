import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { OnRevoked } from '../../src/gateway/ports.ts';
import type { Host } from '../../src/host.ts';
import { fakeModule } from '../support/fake-start.ts';
import { isOut, isTheirs } from '../support/newcomers.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';

const WIFI = 'the wifi password at the cabin is quillmast7';

interface Heard {
  x: VaultLab;
  /** A Mac of the owner that opens the vault as well. */
  mac: ScriptedDevice;
  /** One that does not. */
  other: ScriptedDevice;
  /** Tells the vault that a device has ended, as the gateway does. */
  tell: OnRevoked;
  /** What the next start does before the vault has begun its work. */
  atStart: { run: (h: Host) => void };
}

/** A vault that two devices open, and its own ear for a device that ends. */
async function heard(t: TestContext): Promise<Heard> {
  let ears: OnRevoked[] = [];
  const atStart: Heard['atStart'] = { run: () => undefined };
  const listens = fakeModule('listens', {
    core: true,
    wire(h) {
      ears = [];
      h.extend('devices', (d) => {
        const real = d.onRevoked.bind(d);
        d.onRevoked = (fn) => {
          ears.push(fn);
          real(fn);
        };
      });
    },
    reconcile(h) {
      atStart.run(h);
      return Promise.resolve();
    },
  });
  const x = await vaultLab(t, { modules: [listens] });
  await x.setUp();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const { deviceId: forDevice, ...its } = x.owner.letIn(mac.id, new PairOfKeys().pub);
  const authority = x.phone.own({ kind: 'vault_device', ownerPub: x.owner.pub, forDevice, ...its });
  await x.phone.change('POST', '/vault/device', { authority: authority as unknown as JsonObject });
  const other = await x.add('mac');
  await isTheirs(x, other, mac);
  assert.ok(ears.length > 0);
  const tell: OnRevoked = (tx, id, o) => {
    for (const fn of ears) fn(tx, id, o);
  };
  return { x, mac, other, tell, atStart };
}
const ENDED = { approvalOnly: false, keyIds: [] };
const keys = (x: VaultLab): unknown[] =>
  x.g.rows('SELECT recipient, state, wrap, revoked_at FROM vault_keys ORDER BY recipient');
/** What the owner was told of who opens the vault. */
const said = (x: VaultLab): unknown[] =>
  x.g
    .rows(
      "SELECT json_extract(payload, '$.state') AS s FROM events WHERE type = 'health.changed' AND json_extract(payload, '$.component') = 'vault_key' ORDER BY seq",
    )
    .map((r) => r['s']);

test('revoked.twice: the vault hears of the same device again, and nothing changes nor is said twice', async (t) => {
  const { x, mac, other, tell } = await heard(t);
  const again = (id: string): void => x.g.host.store.tx((tx) => tell(tx, id, ENDED));
  await other.change('POST', `/devices/${mac.id}/revoke`);
  const one = keys(x);
  await x.g.clock.advance(1000);
  again(mac.id);
  assert.deepEqual(keys(x), one);
  assert.deepEqual(said(x), [], 'the phone still opens it');

  await other.change('POST', `/devices/${x.phone.id}/revoke`);
  const none = keys(x);
  assert.deepEqual(said(x), ['degraded']);
  await x.g.clock.advance(1000);
  for (const id of [x.phone.id, mac.id, x.phone.id]) again(id);
  assert.deepEqual(keys(x), none);
  assert.deepEqual(said(x), ['degraded']);
});

test('revoked.before_work: the ledger ends devices before the vault has begun, and the owner hears once that nobody opens it', async (t) => {
  const { x, mac, other, tell, atStart } = await heard(t);
  // The paper key of the set-up was replaced, so it opens nothing either.
  await x.newPaper();
  await x.say(x.g.thread(), WIFI, other);
  let wasTold = 0;
  atStart.run = (h) => {
    // As after a restore: this copy of the database does not know of it yet, and each line is told.
    for (const { id } of [x.phone, mac, x.phone, mac])
      h.store.tx((tx) => {
        h.port('devices').endAgain(tx, { deviceId: id, at: x.g.clock.now() });
        tell(tx, id, ENDED);
        wasTold += 1;
      });
  };
  await x.g.restart();
  assert.equal(wasTold, 4);
  await until(() => said(x).length > 0, 'the word to the owner');
  await x.g.host.port('vault').settle();
  assert.deepEqual(said(x), ['degraded']);
  const rows = x.g.rows("SELECT DISTINCT state, wrap FROM vault_keys WHERE recipient <> 'recovery'");
  assert.deepEqual(rows, [{ state: 'revoked', wrap: '' }]);
  await isOut(x.phone);
  // Nothing is closed for a key that nobody has.
  await other.send(x.g.thread(), 'the door code of the shed is 447133');
  assert.deepEqual(
    x.items().map((i) => i.state),
    ['in_force', 'provisional'],
  );
});

test('revoked.no_throw: a fault in the vault keeps no device and stops no start, and the device opens nothing', async (t) => {
  const { x, mac, other, atStart } = await heard(t);
  await x.say(x.g.thread(), WIFI, other);
  const [item] = x.items();
  // Past the store, which lets no module make a trigger and has the file to itself while it is open.
  await x.g.stop();
  const db = new DatabaseSync(x.g.dir.database);
  db.exec("CREATE TRIGGER no_change BEFORE UPDATE ON vault_keys BEGIN SELECT RAISE(ABORT, 'made up'); END");
  db.close();
  await x.g.restart();
  await other.change('POST', `/devices/${mac.id}/revoke`);
  await isOut(mac);
  assert.ok(x.log().includes('vault.revoke_failed'));
  // Its row could not be changed. It counts for nothing, and nobody makes a new key for it.
  const row = x.g.rows('SELECT state FROM vault_keys WHERE recipient = ?', mac.id);
  assert.deepEqual(row, [{ state: 'in_force' }]);
  assert.deepEqual(
    (await x.keys()).holders.map((h) => h.recipient),
    [x.phone.id, 'recovery'],
  );
  assert.equal((await x.open(item?.id ?? ''))['password'], 'quillmast7');

  // The same in a start: it goes on, and the owner hears that nobody opens the vault.
  atStart.run = (h) =>
    h.store.tx((tx) => h.port('devices').endAgain(tx, { deviceId: x.phone.id, at: x.g.clock.now() }));
  await x.g.restart();
  await isOut(x.phone);
  await until(() => said(x).length > 0, 'the word to the owner');
  assert.deepEqual(said(x), ['degraded']);
  assert.equal((await other.call('GET', '/vault/items'))['opens'], false);
});
