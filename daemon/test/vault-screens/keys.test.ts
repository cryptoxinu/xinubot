import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { routes } from '../../src/routes.ts';
import { noteHost } from '../../src/vault/asks.ts';
import { dropDevice } from '../../src/vault/setup.ts';
import { live, rowsOf } from '../support/lived.ts';
import { filesIn, finds } from '../support/spellings.ts';
import { isTheirs } from '../support/newcomers.ts';
import { until } from '../support/scripted-client.ts';
import { SAY_FIRST, itIsMine, says, withStranger } from '../support/strangers.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';
import { askOf, vaultOwner } from '../support/vault-owner.ts';

const WIFI = 'the wifi password at the cabin is quillmast7';

test("keys.setup: the first signature gives the vault the owner's key, whose private half is nowhere but on the phone", async (t) => {
  const x = await vaultLab(t);
  const threadId = x.g.thread();
  await x.say(threadId, WIFI);
  assert.deepEqual(await x.phone.call('GET', '/vault/items').then(({ setUp, opens }) => [setUp, opens]), [
    false,
    false,
  ]);
  // Before that nobody opens it on a phone.
  const [item] = x.items();
  assert.ok(item !== undefined && item.state === 'provisional');
  await assert.rejects(x.open(item.id), { code: 'needs_device' });

  await x.setUp();
  const list = await x.phone.call('GET', '/vault/items');
  assert.deepEqual([list['setUp'], list['opens']], [true, true]);
  // What was taken in before is closed for the owner now, and this Mac has no way in.
  assert.deepEqual(x.g.rows('SELECT host_wrap FROM vault_versions'), [{ host_wrap: null }]);
  assert.equal(x.items()[0]?.state, 'in_force');
  // The apps hear of it, as they said that it was not closed yet.
  const told = (): unknown[] => x.g.rows("SELECT seq FROM events WHERE type = 'vault.changed'");
  assert.equal(told().length, 1);
  assert.equal((await x.open(item.id))['password'], 'quillmast7');

  const places = new Map<string, Buffer | string>([
    ...filesIn(x.g.dir.root),
    ['the log', x.log()],
    ['the calls to Xinu Host', JSON.stringify(x.mac.calls)],
    ['what the phone got', JSON.stringify([x.phone.applied(), x.phone.frames()])],
  ]);
  assert.ok(finds(x.owner.pub, places).length > 0, 'the search sees the public half');
  assert.deepEqual(finds(x.owner.secret, places), []);
  // The app may have missed the answer.
  await x.setUp();
  assert.deepEqual(
    x.g.rows('SELECT recipient FROM vault_keys ORDER BY recipient').map((r) => r['recipient']),
    [x.phone.id, 'recovery'],
  );
  assert.equal(told().length, 1);
});

test('keys.setup: a key that the owner did not sign, or a second one, is refused and leaves no trace', async (t) => {
  const x = await vaultLab(t);
  const wrap = x.owner.letIn(x.phone.id, x.chip.pub);
  x.mac.vault.recoveryPub = new PairOfKeys().pub;
  const paper = x.owner.letIn('recovery', x.mac.vault.recoveryPub);
  const body = { kind: 'vault_setup' as const, ownerPub: x.owner.pub, wraps: [wrap, paper] };
  const post = (authority: object): Promise<JsonObject> =>
    x.phone.change('POST', '/vault/setup', { authority: authority as JsonObject });
  await assert.rejects(post({ ...x.phone.own(body, newKey()), keyId: x.phone.approve?.keyId }), {
    code: 'bad_signature',
  });
  await assert.rejects(post(x.phone.own({ ...body, wraps: [{ ...wrap, deviceId: 'dev_other' }, paper] })), {
    code: 'invalid_argument',
  });
  await assert.rejects(post(x.phone.own({ ...body, wraps: [{ ...wrap, vaultPub: 'AAAA' }, paper] })), {
    code: 'invalid_argument',
  });
  // Xinu Host checks the signature itself, whatever the daemon thinks of it.
  const { verify } = x.mac.vault;
  x.mac.vault.verify = () => verify({ ...x.phone.own(body, newKey()), keyId: 'key_other' });
  await assert.rejects(post(x.phone.own(body)), { code: 'bad_signature' });
  x.mac.vault.verify = verify;
  assert.deepEqual(x.g.rows('SELECT * FROM vault_keys'), []);
  assert.equal(x.mac.vault.ownerPub, null);

  await x.setUp();
  const other = new PairOfKeys();
  await assert.rejects(x.setUp({ ownerPub: other.pub }), { code: 'conflict' });
  assert.equal(x.mac.vault.ownerPub, x.owner.pub);
});

for (const arrived of [true, false])
  test(`keys.setup: with its answer lost ${arrived ? 'the vault is set up soon after, without a start or a tap' : 'before Xinu Host heard of it, the same signature sets it up later'}`, async (t) => {
    const x = await vaultLab(t);
    await x.say(x.g.thread(), WIFI);
    const { vault } = x.mac;
    const setUp = vault.setUp.bind(vault);
    vault.setUp = (s) => {
      if (arrived) setUp(s);
      throw new Error('the answer is lost');
    };
    await assert.rejects(x.setUp());
    vault.setUp = setUp;
    const states = (): unknown[] => x.g.rows('SELECT state FROM vault_keys').map((r) => r['state']);
    assert.deepEqual(states(), ['waiting', 'waiting']);
    await x.g.clock.advance(3000);
    if (!arrived) {
      await x.g.host.port('vault').settle();
      assert.deepEqual(states(), ['waiting', 'waiting'], 'it may still be on its way');
      await x.setUp();
    }
    await until(() => x.items()[0]?.state === 'in_force', 'the key of the owner');
    assert.deepEqual(states(), ['in_force', 'in_force']);
    const list = await x.phone.call('GET', '/vault/items');
    assert.deepEqual([list['setUp'], list['opens']], [true, true]);
    assert.equal((await x.open(x.items()[0]?.id ?? ''))['password'], 'quillmast7');
  });

test('keys.setup: the next signature after a lost answer finds the key that Xinu Host took, and none replaces it', async (t) => {
  const x = await vaultLab(t);
  const { vault } = x.mac;
  const setUp = vault.setUp.bind(vault);
  vault.setUp = (s) => {
    setUp(s);
    throw new Error('the answer is lost');
  };
  await assert.rejects(x.setUp());
  vault.setUp = setUp;
  await assert.rejects(x.setUp({ ownerPub: new PairOfKeys().pub }), { code: 'conflict' });
  assert.equal(vault.ownerPub, x.owner.pub);
  const list = await x.phone.call('GET', '/vault/items');
  assert.deepEqual([list['ownerPub'], list['opens']], [x.owner.pub, true]);
});

test('keys.setup: a further device that approves opens the vault once the first one adds it, until it is revoked', async (t) => {
  const x = await vaultLab(t);
  await x.say(x.g.thread(), WIFI);
  await x.setUp();
  const [item] = x.items();
  assert.ok(item !== undefined);
  const [mac, cli] = [await x.add('mac'), await x.add('cli')];
  await isTheirs(x, mac);
  const at = `/vault/items/${item.id}/envelope`;
  await assert.rejects(mac.call('GET', at), { code: 'needs_device' });

  const chip = new PairOfKeys();
  const add = (forDevice: string): Promise<JsonObject> => {
    const { deviceId, ...its } = x.owner.letIn(forDevice, chip.pub);
    const authority = x.phone.own({
      ...{ kind: 'vault_device', ownerPub: x.owner.pub, forDevice: deviceId },
      ...its,
    });
    return x.phone.change('POST', '/vault/device', { authority: authority as unknown as JsonObject });
  };
  await add(mac.id);
  const { ownerWrap } = await mac.call('GET', at);
  assert.equal(chip.open(ownerWrap as string), x.owner.secret);
  // A program lists what there is and opens nothing, and nobody can add it.
  await assert.rejects(add(cli.id), { code: 'policy_blocked' });
  assert.equal((await cli.raw('GET', at)).status, 403);
  assert.equal(((await cli.call('GET', '/vault/items'))['items'] as JsonObject[]).length, 1);

  await x.phone.change('POST', `/devices/${mac.id}/revoke`);
  assert.ok((await mac.raw('GET', at)).status >= 400);
  assert.deepEqual(x.g.rows('SELECT wrap, state FROM vault_keys WHERE recipient = ?', mac.id), [
    { wrap: '', state: 'revoked' },
  ]);
});

test('keys.new_approval: a device with a new approval key opens nothing with its old wrap, until it is let in again', async (t) => {
  const x = await vaultLab(t);
  await x.say(x.g.thread(), WIFI);
  await x.setUp();
  const [item] = x.items();
  assert.ok(item !== undefined);
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const letIn = async (chip: PairOfKeys): Promise<void> => {
    const { deviceId: forDevice, ...its } = x.owner.letIn(mac.id, chip.pub);
    const authority = x.phone.own({ kind: 'vault_device', ownerPub: x.owner.pub, forDevice, ...its });
    await x.phone.change('POST', '/vault/device', { authority: authority as unknown as JsonObject });
  };
  const at = `/vault/items/${item.id}/envelope`;
  const opens = async (): Promise<unknown> => (await mac.call('GET', '/vault/items'))['opens'];
  await letIn(new PairOfKeys());
  assert.equal(await opens(), true);

  // The faces on it changed, so the owner let it in with new keys. Its first request puts them in force.
  await x.phone.enrol(mac.offer({ approve: true }));
  await mac.call('GET', '/inbox');
  await isTheirs(x, mac);
  assert.equal(await opens(), false, 'the wrap of before counts for the approval key of before');
  await assert.rejects(mac.call('GET', at), { code: 'needs_device' });

  const chip = new PairOfKeys();
  const asked = await mac.change('POST', '/vault/ask', { ask: askOf(mac, chip) });
  assert.equal(asked['opens'], false);
  await letIn(chip);
  assert.equal(await opens(), true);
  const { ownerWrap } = await mac.call('GET', at);
  assert.equal(chip.open(ownerWrap as string), x.owner.secret);
});

test('keys.last_device: a new face on the only device closes the vault, and the owner hears of it in the same step', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  assert.equal((await x.ask())['opens'], true, 'its key opens the vault, so nothing changes');
  assert.equal((await x.ask(new PairOfKeys()))['opens'], false);
  const said = x.g
    .rows("SELECT payload FROM events WHERE type = 'health.changed'")
    .map((r) => String(r['payload']));
  assert.equal(said.filter((p) => p.includes('vault_key') && p.includes('degraded')).length, 1);
});

test('keys.in_question: a device that the owner is still asked about sets no vault up, chooses nothing and is let in by nobody', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [says('Noted.')]);
  const its = vaultOwner(mac, d.mac.vault);
  await assert.rejects(its.setUp(), SAY_FIRST);
  assert.deepEqual(d.rows('SELECT * FROM vault_keys'), []);
  const own = vaultOwner(d.phone, d.mac.vault);
  await own.setUp();
  await d.ask(threadId, WIFI);
  const item = String(d.rows('SELECT id FROM vault_items')[0]?.['id']);

  // Not even by the owner's own device: that would be a yes to the question that nobody saw.
  const chip = new PairOfKeys();
  const letIn = (): Promise<JsonObject> => {
    const { deviceId: forDevice, ...wrap } = own.owner.letIn(mac.id, chip.pub);
    const body = { kind: 'vault_device' as const, ownerPub: own.owner.pub, forDevice, ...wrap };
    return d.phone.change('POST', '/vault/device', { authority: d.phone.own(body) as unknown as JsonObject });
  };
  await assert.rejects(its.ask(), SAY_FIRST);
  await assert.rejects(letIn(), { code: 'policy_blocked' });
  await assert.rejects(mac.change('POST', `/vault/items/${item}/choice`, { choice: 'never' }), SAY_FIRST);
  await itIsMine(d, mac);
  await letIn();
  assert.equal((await mac.call('GET', '/vault/items'))['opens'], true);

  // Asked about once more, it is none of those that open the vault, whatever it was given before.
  const open = (): string[] =>
    d.host
      .port('devices')
      .list()
      .flatMap((x) => (x.opensVault === true ? [x.id] : []));
  assert.deepEqual(open().sort(), [d.phone.id, mac.id].sort());
  const settled = (at: number | null): void =>
    d.store.tx((tx) => {
      tx.prepare('UPDATE devices SET vouched_at = ? WHERE id = ?').run([at, mac.id]);
    });
  settled(null);
  assert.deepEqual(open(), [d.phone.id], 'without the phone nobody would open it');
  const named = async (): Promise<string[]> => (await own.keys()).holders.map((h) => h.recipient).sort();
  assert.deepEqual(await named(), [d.phone.id, 'recovery'], 'a new key is not made for it');
  assert.equal((await mac.call('GET', '/vault/items'))['opens'], false);
  await assert.rejects(mac.call('GET', `/vault/items/${item}/envelope`), { code: 'needs_device' });
  settled(1);
  assert.deepEqual(open().sort(), [d.phone.id, mac.id].sort());
  assert.deepEqual(await named(), [d.phone.id, mac.id, 'recovery'].sort());
  assert.equal((await mac.call('GET', '/vault/items'))['opens'], true);

  // With the phone gone too a yes to that question opens the vault, so nobody starts it again meanwhile.
  settled(null);
  d.store.tx((tx) => dropDevice(tx, d.phone.id, 1));
  const { setUp, closed } = await mac.call('GET', '/vault/items');
  assert.deepEqual([setUp, closed], [true, undefined]);
  settled(1);
  assert.deepEqual(open(), [mac.id]);
});
test('keys.last_device: what comes after the last device that opened the vault went stays open for this Mac, and the owner hears of it at once', async (t) => {
  const x = await vaultLab(t);
  const threadId = x.g.thread();
  await x.setUp();
  // Or the paper key would still open what comes.
  await x.newPaper();
  await x.say(threadId, WIFI);
  const [cabin] = x.items();
  assert.ok(cabin !== undefined);
  await x.choose(cabin.id, 'always');
  const opensVault = (): string[] =>
    x.g.host
      .port('devices')
      .list()
      .filter((d) => d.opensVault === true)
      .map((d) => d.id);
  assert.deepEqual(opensVault(), [x.phone.id], 'Xinu Host says it before the last one is revoked');
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const health = (): unknown[] =>
    x.g
      .rows(
        "SELECT json_extract(payload, '$.state') AS s FROM events WHERE type = 'health.changed' AND json_extract(payload, '$.component') = 'vault_key'",
      )
      .map((r) => r['s']);
  assert.deepEqual(health(), []);

  await mac.change('POST', `/devices/${x.phone.id}/revoke`);
  assert.deepEqual(health(), ['degraded'], 'in the same step, and not at the next start');
  assert.deepEqual(opensVault(), []);

  // From the chat, from a form, and of an item that is there: nothing is sealed for a key that nobody has.
  await x.say(threadId, 'my netflix login is sam@example.com / Trout77!x', mac);
  await mac.change('POST', '/secrets/vault', {
    item: { kind: 'key', space: 'personal', fields: [{ name: 'key', value: 'under the blue pot' }] },
  });
  const later = x.items().filter((i) => i.id !== cabin.id);
  assert.deepEqual(later.map((i) => [i.kind, i.state]).sort(), [
    ['key', 'provisional'],
    ['login', 'provisional'],
  ]);
  assert.deepEqual(
    later.map((i) => i.fields()['password'] ?? i.fields()['key']).sort(),
    ['Trout77!x', 'under the blue pot'],
    'this Mac still opens them',
  );
  // Neither a choice nor a start closes one for good.
  await mac.change('POST', `/vault/items/${later[0]?.id}/choice`, { choice: 'never' });
  await mac.change('POST', `/vault/items/${cabin.id}/choice`, { choice: 'ask' });
  await x.g.host.port('vault').settle();
  assert.deepEqual(
    x.g.rows('SELECT 1 FROM vault_versions WHERE host_wrap IS NULL'),
    [],
    'each can still be opened by somebody',
  );
  assert.equal(x.mac.vault.chosen.get(cabin.id)?.choice, 'ask');
});

/** The phone opens nothing any more, as after it was revoked. */
const dropPhone = (x: VaultLab): void =>
  x.g.host.store.tx((tx) => dropDevice(tx, x.phone.id, x.g.clock.now()));

test('keys.last_device: when it goes while Xinu Host seals a new value, the value is sealed once more and stays open for this Mac', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  await x.newPaper();
  const mac = await x.add('mac');
  await isTheirs(x, mac);
  const { vault } = x.mac;
  const seal = vault.seal.bind(vault);
  const before = vault.seals;
  vault.seal = (p) => {
    const answer = seal(p);
    if (p.ownerPub !== undefined) dropPhone(x);
    return answer;
  };
  await x.say(x.g.thread(), WIFI, mac);
  assert.equal(vault.seals - before, 2, 'the first envelope was for a key that nobody has any more');
  const [item] = x.items();
  assert.equal(item?.state, 'provisional');
  assert.equal(item.fields()['password'], 'quillmast7');
  assert.deepEqual(x.g.rows('SELECT 1 FROM vault_versions WHERE host_wrap IS NULL'), []);
});

test('keys.last_device: when it goes while Xinu Host closes what was waiting, that stays open for this Mac', async (t) => {
  const x = await vaultLab(t);
  await x.say(x.g.thread(), WIFI);
  const { vault } = x.mac;
  const settle = vault.settle.bind(vault);
  let closed = 0;
  vault.settle = (p) => {
    const answer = settle(p);
    closed += answer.items.length;
    dropPhone(x);
    // And the paper key was replaced, so that one opens nothing either.
    const recoveryPub = new PairOfKeys().pub;
    vault.recoveryPub = recoveryPub;
    noteHost(x.g.host.store, { ownerPub: x.owner.pub, recoveryPub }, x.g.clock.now());
    return answer;
  };
  await x.setUp();
  assert.ok(closed > 0);
  const [item] = x.items();
  assert.equal(item?.state, 'provisional');
  assert.equal(item.fields()['password'], 'quillmast7');
});

test('keys.apps_only: a sealed item goes to a phone or a Mac and to no other kind of device, whatever lies in the vault for it', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  await x.say(x.g.thread(), WIFI);
  const id = x.items()[0]?.id ?? '';
  // The gateway refuses the others before that, so the route is asked by itself, for a device that has a way in.
  const route = routes.get('GET /vault/items/{id}/envelope');
  assert.ok(route !== undefined);
  const as = (kind: 'phone' | 'mac' | 'cli' | 'node'): unknown =>
    x.g.host.store.tx((tx) =>
      route.handle(
        tx,
        { params: { id }, query: {}, body: undefined },
        { deviceId: x.phone.id, kind, epoch: x.phone.epoch },
        undefined,
      ),
    );
  for (const kind of ['phone', 'mac'] as const) assert.equal((as(kind) as { status: number }).status, 200);
  for (const kind of ['cli', 'node'] as const) assert.throws(() => as(kind), { code: 'needs_device' });
});

describe('the started daemon', { concurrency: 2 }, () => {
  for (const point of ['vault.setup_noted:1', 'vault.setup_held:1', 'before_accept_commit:1'])
    void test(`keys.setup: killed at ${point}, the next start knows which key is in use, and the phone opens it`, async (t) => {
      const x = await live(t);
      const first = await x.start(point);
      const owner = vaultOwner(x.phone, x.vault());
      await assert.rejects(owner.setUp());
      assert.equal((await first.ended).signal, 'SIGKILL');
      const isKnown = x.vault().ownerPub !== null;
      assert.equal(isKnown, !point.includes('noted'));

      const second = await x.start();
      // At the last point the daemon had written it down already, so the start has nothing to find.
      if (point.includes('held')) await second.logged('vault.key_found');
      const list = await x.phone.call('GET', '/vault/items');
      assert.deepEqual([list['setUp'], list['opens']], [isKnown, isKnown]);
      await owner.setUp();
      await x.phone.send(x.threadId, WIFI);
      const { items } = await x.phone.call('GET', '/vault/items');
      const [item] = items as { id: string }[];
      assert.equal((await owner.open(item?.id ?? ''))['password'], 'quillmast7');
      await x.end(second);
      assert.deepEqual(rowsOf(x.data, 'SELECT recipient, state FROM vault_keys ORDER BY recipient'), [
        { recipient: x.phone.id, state: 'in_force' },
        { recipient: 'recovery', state: 'in_force' },
      ]);
    });
});

test('keys.copy: a daemon that waits for the word of the owner after an update tells Xinu Host nothing of the vault', async (t) => {
  const asked = async (isCopy: boolean): Promise<string[]> => {
    const x = await vaultLab(t, { isCopy });
    return x.mac.calls.map((c) => c.method).filter((m) => m.startsWith('vault.'));
  };
  assert.ok((await asked(false)).includes('vault.keys'), 'any other looks which key Xinu Host has');
  assert.deepEqual(await asked(true), []);
});
