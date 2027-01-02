import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { JsonObject, OwnerSigned, VaultEnvelope, VaultEnvelopeAnswer } from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../src/errors.ts';
import type { Updates } from '../../src/update/service.ts';
import { locksText } from '../../src/vault/rekey.ts';
import { fakeModule } from '../support/fake-start.ts';
import type { FakeVault } from '../support/fake-vault.ts';
import { live, rowsOf } from '../support/lived.ts';
import { isTheirs } from '../support/newcomers.ts';
import { until } from '../support/scripted-client.ts';
import { filesIn, finds } from '../support/spellings.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';
import { vaultOwner } from '../support/vault-owner.ts';

const CABIN = 'wifi: BlueHeron / quillmast-lake-77';
const OFFICE = 'wifi: RedHeron / fjord-lamp-31';
const HARBOUR = 'wifi: GreyHeron / sparrow-tin-95';

type Rows = readonly Record<string, unknown>[];
/** Which of these keys open each version, by its lock in the database. */
function openedBy(vault: FakeVault, rows: Rows, keys: readonly PairOfKeys[]): number[][] {
  return rows.map((r) => {
    const e = JSON.parse(String(r['envelope'])) as VaultEnvelope;
    return keys.flatMap((k, i) => {
      try {
        vault.read(e, k);
        return [i];
      } catch {
        return [];
      }
    });
  });
}
const VERSIONS = 'SELECT * FROM vault_versions ORDER BY item_id, version';
const versions = (x: VaultLab): Rows => x.g.rows(VERSIONS);
const post = (x: VaultLab, authority: OwnerSigned): Promise<JsonObject> =>
  x.phone.change('POST', '/vault/rekey', { authority: authority as unknown as JsonObject });

/** The phone lets another device in with the owner's key. */
function letIn(x: VaultLab, device: string, chip: PairOfKeys, owner = x.owner): Promise<JsonObject> {
  const { deviceId: forDevice, ...its } = owner.letIn(device, chip.pub);
  const authority = x.phone.own({ kind: 'vault_device', ownerPub: owner.pub, forDevice, ...its });
  return x.phone.change('POST', '/vault/device', { authority: authority as unknown as JsonObject });
}

/**
 * Two items. The cabin has a second value that waits for the owner's word, so it opens with the first. The office is on
 * "Always".
 */
async function twoItems(x: VaultLab): Promise<{ cabin: string; office: string; threadId: string }> {
  const threadId = x.g.thread();
  await x.setUp();
  await x.say(threadId, CABIN);
  await x.say(threadId, OFFICE);
  await x.say(threadId, 'wifi: BlueHeron / birch-lane-52');
  const byName = (network: string): string => x.items().find((i) => i.plain['network'] === network)?.id ?? '';
  const [cabin, office] = [byName('BlueHeron'), byName('RedHeron')];
  await x.choose(office, 'always');
  return { cabin, office, threadId };
}

test('revoke.wrap_gone: after another key took the place of the old one, no lock of the old one is left and the phone opens all', async (t) => {
  const x = await vaultLab(t);
  const { cabin, office } = await twoItems(x);
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const chip = new PairOfKeys();
  await letIn(x, mac.id, chip);
  const { ownerWrap: wrapped } = (await mac.call(
    'GET',
    `/vault/items/${cabin}/envelope`,
  )) as unknown as VaultEnvelopeAnswer;

  await x.phone.change('POST', `/devices/${mac.id}/revoke`);
  assert.ok((await mac.raw('GET', `/vault/items/${cabin}/envelope`)).status >= 400);
  const before = versions(x);
  assert.ok(before.length >= 3, String(before.length));
  // Its owner may have kept what the Mac once got.
  const kept = PairOfKeys.of(chip.open(wrapped));
  assert.deepEqual(openedBy(x.mac.vault, before, [kept]).flat().length, before.length);

  const next = await x.rekey();
  const after = versions(x);
  assert.deepEqual(
    openedBy(x.mac.vault, after, [kept, x.owner, next]),
    after.map(() => [2]),
  );
  assert.equal((await x.open(cabin))['password'], 'quillmast-lake-77');
  assert.deepEqual(
    x.g.rows('SELECT recipient, owner_pub, state FROM vault_keys').map((r) => ({ ...r })),
    [{ recipient: x.phone.id, owner_pub: next.pub, state: 'in_force' }],
  );
  // "Always" is a promise to the owner's bots, and the owner has not taken it back.
  assert.equal(
    (await x.phone.call('GET', `/vault/items/${office}`).then((a) => a['item'] as JsonObject))['choice'],
    'always',
  );
  assert.notEqual(after.find((v) => v['item_id'] === office)?.['host_wrap'], null);
  const places = new Map<string, Buffer | string>([
    ...filesIn(x.g.dir.root),
    ['the log', x.log()],
    ['the calls to Xinu Host', JSON.stringify(x.mac.calls)],
  ]);
  for (const key of [x.owner, next]) assert.deepEqual(finds(key.secret, places), []);
});

test('rekey: locks that were made from others, for another key or not for all are refused, and the old key stays', async (t) => {
  const x = await vaultLab(t);
  const { threadId } = await twoItems(x);
  const all = (): number[][] => openedBy(x.mac.vault, versions(x), [x.owner]);
  const old = all().map(() => [0]);
  const refused = async (body: Parameters<typeof x.phone.own>[0], code = 'conflict'): Promise<void> => {
    await assert.rejects(post(x, x.phone.own(body)), { code });
    assert.deepEqual(all(), old);
    assert.equal(x.mac.vault.ownerPub, x.owner.pub);
  };

  const one = await x.prepareRekey();
  await refused({ ...one.body, digest: 'ab' });
  await refused({ ...one.body, items: one.locks.length - 1 });
  await refused({ ...one.body, former: new PairOfKeys().pub });
  await refused({ ...one.body, ownerPub: new PairOfKeys().pub });
  await refused({ ...one.body, wraps: [] }, 'invalid_argument');
  // A lock that was made from one that is there no more.
  const [first] = one.locks;
  assert.ok(first !== undefined);
  await assert.rejects(
    x.phone.change('POST', '/vault/locks', { locks: [{ ...first, from: 'x' } as unknown as JsonObject] }),
    { code: 'conflict' },
  );
  // A value that came after the locks were made has none, so the phone looks again.
  await x.say(threadId, HARBOUR);
  old.push([0]);
  await refused(one.body);
  // Xinu Host checks the signature by itself.
  const again = await x.prepareRekey();
  const { verify } = x.mac.vault;
  x.mac.vault.verify = () => verify({ ...x.phone.own(again.body), signature: 'x' });
  await refused(again.body, 'bad_signature');
  x.mac.vault.verify = verify;
  assert.deepEqual(x.g.rows('SELECT 1 FROM vault_versions WHERE next_owner IS NOT NULL'), []);
  assert.equal(x.g.rows('SELECT 1 FROM vault_keys').length, 2, 'the phone and the paper key');

  const last = await x.rekey();
  assert.deepEqual(
    openedBy(x.mac.vault, versions(x), [x.owner, last]),
    old.map(() => [1]),
  );
});

test('rekey: a value that comes while Xinu Host is just taking the new key opens with the new one', async (t) => {
  const x = await vaultLab(t);
  const { threadId } = await twoItems(x);
  const { vault } = x.mac;
  const rekey = vault.rekey.bind(vault);
  const next = await x.prepareRekey();
  // The channel breaks after Xinu Host took it, so the daemon does not know.
  vault.rekey = (s) => {
    rekey(s);
    throw new Error('the answer is lost');
  };
  const signed = x.phone.own(next.body);
  await assert.rejects(post(x, signed));
  await x.say(threadId, HARBOUR);
  const harbour = x.items().find((i) => i.state === 'provisional');
  assert.ok(harbour !== undefined, 'nobody has a key for it yet but this Mac');
  // It is never closed for the old key: the new one is in force first, although its answer was lost.
  await x.g.host.port('vault').settle();
  assert.equal(x.items().find((i) => i.id === harbour.id)?.state, 'in_force');
  assert.equal((await x.open(harbour.id))['password'], 'sparrow-tin-95');

  // The phone tries it once more, as it has heard nothing.
  vault.rekey = rekey;
  await post(x, signed);
  assert.deepEqual(
    openedBy(vault, versions(x), [x.owner, next.owner]),
    versions(x).map(() => [1]),
  );
  assert.equal(x.items().find((i) => i.id === harbour.id)?.state, 'in_force');
  assert.equal((await x.open(harbour.id))['password'], 'sparrow-tin-95');
});

/** Xinu Host takes the next new key, and its answer never arrives. Gives what the phone had signed. */
async function lostAnswer(
  x: VaultLab,
  next: { body: Parameters<typeof x.phone.own>[0] },
): Promise<OwnerSigned> {
  const { vault } = x.mac;
  const real = vault.rekey.bind(vault);
  vault.rekey = (s) => {
    real(s);
    throw new Error('the answer is lost');
  };
  const signed = x.phone.own(next.body);
  await assert.rejects(post(x, signed));
  vault.rekey = real;
  assert.equal(isWaiting(x), true);
  return signed;
}
const isWaiting = (x: VaultLab): boolean =>
  x.g.rows("SELECT 1 FROM meta WHERE key = 'vault_rekey'").length > 0;

for (const how of ['removed', 'undone'])
  test(`rekey.item_gone: an item that is ${how} while the new key waits does not hold it up`, async (t) => {
    const x = await vaultLab(t);
    const { cabin, office, threadId } = await twoItems(x);
    const { messageId } = await x.say(threadId, HARBOUR);
    const harbour = x.items().find((i) => i.plain['network'] === 'GreyHeron')?.id ?? '';
    const next = await x.prepareRekey();
    const signed = await lostAnswer(x, next);
    if (how === 'removed') await x.phone.change('POST', `/vault/items/${harbour}/forget`);
    else await x.phone.change('POST', `/vault/items/${harbour}/put-back`, { messageId });

    await post(x, signed);
    assert.equal(isWaiting(x), false);
    assert.deepEqual(
      openedBy(x.mac.vault, versions(x), [x.owner, next.owner]),
      versions(x).map(() => [1]),
    );
    assert.ok(versions(x).length >= 3);
    assert.equal((await x.open(cabin))['password'], 'quillmast-lake-77');
    assert.equal((await x.open(office))['password'], 'fjord-lamp-31');
    // And the key can be changed again.
    const last = await x.rekey();
    assert.deepEqual(
      openedBy(x.mac.vault, versions(x), [next.owner, last]),
      versions(x).map(() => [1]),
    );
  });

test('rekey.no_lock: a version without a lock for the new key is never lost, and then no lock is changed', async (t) => {
  const x = await vaultLab(t);
  const { cabin } = await twoItems(x);
  const next = await x.prepareRekey();
  const signed = await lostAnswer(x, next);
  x.g.host.store.tx((tx) =>
    tx.prepare('UPDATE vault_versions SET next_owner = NULL WHERE item_id = ?').run([cabin]),
  );
  await assert.rejects(post(x, signed));
  assert.deepEqual(
    openedBy(x.mac.vault, versions(x), [x.owner, next.owner]),
    versions(x).map(() => [0]),
  );
});

test('rekey.finishes_alone: a new key whose answer was lost is in force soon after, without a start or a tap', async (t) => {
  const x = await vaultLab(t);
  const { cabin, threadId } = await twoItems(x);
  const next = await x.prepareRekey();
  await lostAnswer(x, next);
  await x.say(threadId, HARBOUR);
  await x.g.clock.advance(3000);
  await until(() => !isWaiting(x) && x.items().every((i) => i.state !== 'provisional'), 'the new key');
  assert.deepEqual(
    openedBy(x.mac.vault, versions(x), [x.owner, next.owner]),
    versions(x).map(() => [1]),
  );
  assert.equal((await x.open(cabin))['password'], 'quillmast-lake-77');
});

test('rekey.finishes_first: the next change of the key ends the one that waits, and then goes through', async (t) => {
  const x = await vaultLab(t);
  await twoItems(x);
  const next = await x.prepareRekey();
  await lostAnswer(x, next);
  const last = await x.rekey();
  assert.deepEqual(
    openedBy(x.mac.vault, versions(x), [x.owner, next.owner, last]),
    versions(x).map(() => [2]),
  );
});

test('rekey.nobody_left: a new key whose only device is revoked while it waits takes the vault from no other one', async (t) => {
  const x = await vaultLab(t);
  const { cabin } = await twoItems(x);
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const chip = new PairOfKeys();
  await letIn(x, mac.id, chip);
  await lostAnswer(x, await x.prepareRekey());
  await mac.change('POST', `/devices/${x.phone.id}/revoke`);
  await x.g.host.port('vault').settle();
  assert.equal(isWaiting(x), false);

  const own = vaultOwner(mac, x.mac.vault, { owner: x.owner, chip });
  assert.equal((await own.open(cabin))['password'], 'quillmast-lake-77');
  const last = await own.rekey();
  assert.deepEqual(
    openedBy(x.mac.vault, versions(x), [x.owner, last]),
    versions(x).map(() => [1]),
  );
  assert.equal((await own.open(cabin))['password'], 'quillmast-lake-77');
});

test('rekey.device_gone: a device that is gone is not among those that get the new key, so the change goes through', async (t) => {
  const x = await vaultLab(t);
  const { cabin } = await twoItems(x);
  const stays = await x.add('mac');
  await isTheirs(x, stays);
  const goes = await x.add('mac');
  // The phone let it in, so the other one says it.
  await isTheirs(x, goes, stays);
  const chip = new PairOfKeys();
  await letIn(x, stays.id, chip);
  await letIn(x, goes.id, new PairOfKeys());
  const named = async (): Promise<string[]> => (await x.keys()).holders.map((h) => h.recipient).sort();
  assert.deepEqual(await named(), [x.phone.id, stays.id, goes.id, 'recovery'].sort());

  await x.phone.change('POST', `/devices/${goes.id}/revoke`);
  assert.deepEqual(await named(), [x.phone.id, stays.id, 'recovery'].sort());
  // As the app does it: a wrap for each one that the daemon names.
  const { holders } = await x.keys();
  const next = await x.prepareRekey();
  const wraps = holders.map((h) => next.owner.letIn(h.recipient, h.vaultPub));
  await post(x, x.phone.own({ ...next.body, wraps }));
  assert.deepEqual(await named(), [x.phone.id, stays.id, 'recovery'].sort());
  const own = vaultOwner(stays, x.mac.vault, { owner: next.owner, chip });
  assert.equal((await own.open(cabin))['password'], 'quillmast-lake-77');
});

test('rekey.nobody_added: while a new key waits no device is let in with the old one, and afterwards it is with the new one', async (t) => {
  const x = await vaultLab(t);
  const { cabin } = await twoItems(x);
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const chip = new PairOfKeys();
  const next = await x.prepareRekey();
  await lostAnswer(x, next);
  await assert.rejects(letIn(x, mac.id, chip), { code: 'conflict' });
  assert.equal(isWaiting(x), true, 'that is why, and not another key');
  assert.deepEqual(x.g.rows('SELECT 1 FROM vault_keys WHERE recipient = ?', mac.id), []);

  await x.g.clock.advance(3000);
  await until(() => !isWaiting(x), 'the new key');
  await letIn(x, mac.id, chip, next.owner);
  const own = vaultOwner(mac, x.mac.vault, { owner: next.owner, chip });
  assert.equal((await own.open(cabin))['password'], 'quillmast-lake-77');
});

test('rekey: when no device opens the vault any more, a new key begins it again, and what is closed stays there', async (t) => {
  const x = await vaultLab(t);
  const { cabin, office, threadId } = await twoItems(x);
  await x.newPaper();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await mac.change('POST', `/devices/${x.phone.id}/revoke`);
  const own = vaultOwner(mac, x.mac.vault);
  const list = await mac.call('GET', '/vault/items');
  // It is set up, and nobody opens it: neither a vault that never was nor one that another device could open.
  assert.deepEqual([list['setUp'], list['closed'], list['opens'], list['host']], [true, true, false, 'same']);
  const { heard } = await own.keys();
  assert.equal(heard.ownerPub, x.owner.pub);
  // It is no first set-up: Xinu Host would lose a key without anybody saying so.
  await assert.rejects(own.setUp(), { code: 'conflict' });

  const next = new PairOfKeys();
  const body = {
    ...{ kind: 'vault_rekey' as const, former: x.owner.pub, ownerPub: next.pub, items: 0 },
    ...{ digest: sha256Hex(locksText([])) },
    wraps: [next.letIn(mac.id, own.chip.pub)],
  };
  await mac.change('POST', '/vault/rekey', { authority: mac.own(body) as unknown as JsonObject });
  await assert.rejects(own.open(cabin), { code: 'vault_unavailable' });
  assert.equal((await mac.call('GET', '/vault/items'))['closed'], undefined);
  const newest = (): Rows => versions(x).filter((v) => String(v['envelope']).includes(keyIdOf(next.pub)));
  // “Always” ended with the phone that signed it. Xinu Host could still open that one, so it is the owner's again.
  await until(() => newest().length > 0, 'the office is sealed for the new key');
  assert.deepEqual(
    newest().map((v) => [v['item_id'], v['host_wrap']]),
    [[office, null]],
  );
  assert.equal((await own.open(office))['password'], 'fjord-lamp-31');
  await x.say(threadId, HARBOUR, mac);
  const others = newest().filter((v) => v['item_id'] !== office);
  assert.equal(others.length, 1);
  assert.equal((await own.open(String(others[0]?.['item_id'])))['password'], 'sparrow-tin-95');
  await assert.rejects(own.open(cabin), { code: 'vault_unavailable' });
});

test('rekey.closed: with only a paper key left that was replaced a new key begins the vault again, and with one that may open it none does', async (t) => {
  const x = await vaultLab(t);
  const { vault } = x.mac;
  const state = async (d = x.phone): Promise<unknown[]> => {
    const { setUp, closed, opens } = await d.call('GET', '/vault/items');
    return [setUp, closed, opens];
  };
  assert.deepEqual(await state(), [false, undefined, false], 'never set up');
  await twoItems(x);
  assert.deepEqual(await state(), [true, undefined, true]);
  vault.recoveryPub = new PairOfKeys().pub;
  await x.letPaperIn();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await mac.change('POST', `/devices/${x.phone.id}/revoke`);
  const own = vaultOwner(mac, vault);
  const again = (): Promise<JsonObject> => {
    const next = new PairOfKeys();
    const body = {
      ...{ kind: 'vault_rekey' as const, former: x.owner.pub, ownerPub: next.pub, items: 0 },
      ...{ digest: sha256Hex(locksText([])), wraps: [next.letIn(mac.id, own.chip.pub)] },
    };
    return mac.change('POST', '/vault/rekey', { authority: mac.own(body) as unknown as JsonObject });
  };
  assert.deepEqual(await state(mac), [true, undefined, false], 'the paper key opens it');
  await assert.rejects(again(), { code: 'conflict' });
  assert.equal(vault.ownerPub, x.owner.pub);

  // Another paper key was made, and no device was left to let it in.
  vault.recoveryPub = new PairOfKeys().pub;
  await own.keys();
  assert.deepEqual(await state(mac), [true, true, false]);
  await again();
  assert.deepEqual(await state(mac), [true, undefined, true]);
});

test('rekey.never_was: a vault that nobody has set up is not started again, and its first set-up goes as ever', async (t) => {
  const x = await vaultLab(t);
  await x.say(x.g.thread(), CABIN);
  const own = vaultOwner(x.phone, x.mac.vault);
  const next = new PairOfKeys();
  const body = {
    ...{ kind: 'vault_rekey' as const, former: '', ownerPub: next.pub, items: 0 },
    ...{ digest: sha256Hex(locksText([])), wraps: [next.letIn(x.phone.id, own.chip.pub)] },
  };
  await assert.rejects(post(x, x.phone.own(body)), { code: 'conflict' });
  assert.equal(x.mac.vault.ownerPub, null, 'Xinu Host was not asked');
  assert.deepEqual(x.g.rows('SELECT recipient FROM vault_keys'), []);
  assert.deepEqual(x.g.rows("SELECT value FROM meta WHERE key = 'vault_rekey'"), []);
  await own.setUp();
  const [item] = x.items();
  assert.equal((await own.open(item?.id ?? ''))['password'], 'quillmast-lake-77');
});

describe('the started daemon', { concurrency: 2 }, () => {
  for (const point of [
    'vault.rekey_noted:1',
    'vault.rekey_held:1',
    'before_accept_commit:1',
    'after_accept_commit:1',
  ])
    void test(`rekey.interrupted: killed at ${point}, every item opens with one key, and the next start finishes`, async (t) => {
      const x = await live(t);
      const first = await x.start();
      const owner = vaultOwner(x.phone, x.vault());
      await owner.setUp();
      await x.phone.send(x.threadId, CABIN);
      await x.phone.send(x.threadId, OFFICE);
      const next = await owner.prepareRekey();
      await x.end(first);

      const second = await x.start(point);
      const signed = x.phone.own(next.body) as unknown as JsonObject;
      await assert.rejects(x.phone.change('POST', '/vault/rekey', { authority: signed }));
      assert.equal((await second.ended).signal, 'SIGKILL');
      const keys = [owner.owner, next.owner];
      const now = (): number[][] => openedBy(x.vault(), rowsOf(x.data, VERSIONS), keys);
      const holds = rowsOf(x.data, "SELECT owner_pub FROM vault_keys WHERE state = 'in_force'");
      const one = keys.findIndex((k) => k.pub === holds[0]?.['owner_pub']);
      assert.deepEqual(now(), [[one], [one]], 'every lock fits the key that the phone has here');

      const third = await x.start();
      const items = (await x.phone.call('GET', '/vault/items'))['items'] as { id: string }[];
      await third.logged('vault.same_key');
      assert.equal(items.length, 2);
      for (const { id } of items)
        assert.match((await owner.open(id))['password'] ?? '', /quillmast-lake-77|fjord-lamp-31/);
      await x.end(third);
      assert.deepEqual(now(), [[1], [1]], 'and in the end it is the new one');
      assert.deepEqual(rowsOf(x.data, "SELECT value FROM meta WHERE key = 'vault_rekey'"), []);
    });
});

test('rekey.digest: the text over the new locks is the one that the device writes', () => {
  // The same example stands in VaultKeysTests.swift.
  const lock = (item: string, version: number) => ({
    item,
    version,
    owner: { key: `k${version}`, encapsulated: `e_${item}`, sealed: `s-${version}` },
  });
  const digest = sha256Hex(locksText([lock('itm_a', 1), lock('itm_b', 12)]));
  assert.equal(digest, '6829e08415e361d6466d5940337f89d85a29f230a9d8c1149f981078276ca562');
});

test('rekey.update: while an update is under way the key waits, except when a device that is gone still has it', async (t) => {
  const isUrgent: boolean[] = [];
  let isUnderWay = true;
  const updates = {
    onAgain: () => undefined,
    keyMayChange: (_: unknown, urgent: boolean) => urgent || !isUnderWay,
    keyChanges(_: unknown, urgent: boolean) {
      isUrgent.push(urgent);
      if (!urgent && isUnderWay) throw new XinuError('conflict', 'once the update has settled');
    },
  } as unknown as Updates;
  const update = fakeModule('update', { wire: (h) => h.provide('updates', updates) });
  const x = await vaultLab(t, { modules: [update] });
  const waits = async (): Promise<boolean | undefined> => (await x.keys()).afterUpdate;

  // The first set-up is a new key too, and leaves nothing here when it has to wait.
  assert.equal(await waits(), true);
  await assert.rejects(x.setUp(), { code: 'conflict' });
  assert.equal(x.g.rows('SELECT 1 FROM vault_keys').length, 0);
  assert.equal(x.mac.vault.ownerPub, null);
  isUnderWay = false;
  const { cabin } = await twoItems(x);
  isUnderWay = true;
  // The same key once more is no change.
  await x.setUp();

  const mac = await x.add('mac');
  await isTheirs(x, mac);
  await letIn(x, mac.id, new PairOfKeys());
  await assert.rejects(x.rekey(), { code: 'conflict' });
  assert.equal(isWaiting(x), false);
  assert.equal(x.mac.vault.ownerPub, x.owner.pub);
  assert.equal(await waits(), true);

  await x.phone.change('POST', `/devices/${mac.id}/revoke`);
  assert.equal(await waits(), undefined);
  const next = await x.rekey();
  assert.equal(x.mac.vault.ownerPub, next.pub);
  assert.equal((await x.open(cabin))['password'], 'quillmast-lake-77');
  // Nobody else has the new key, so the next change waits again.
  assert.equal(await waits(), true);
  assert.deepEqual(isUrgent, [false, false, false, true]);
});
