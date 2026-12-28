import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject, SyncPage, VaultItem } from '@xinu/proto';
import { restoreVault } from '../../src/vault/restore.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import { says, withPaired } from '../support/strangers.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { vaultLab } from '../support/vault-lab.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const save = (phone: ScriptedDevice, value: string, clientOpId = randomUUID()): Promise<JsonObject> =>
  phone.change('POST', '/secrets/vault', {
    clientOpId,
    item: {
      ...{ kind: 'login', space: 'personal', title: 'Shop', site: 'https://shop.example' },
      fields: [
        { name: 'user', value: 'sam' },
        { name: 'password', value },
      ],
    },
  });
const itemOf = (answer: JsonObject): string => (answer['chip'] as { item: string }).item;
const waiting = async (phone: ScriptedDevice): Promise<unknown[]> => {
  const list = await phone.call('GET', '/vault/items');
  return [list['wereAlways'], list['renewed']];
};

const view = async (device: ScriptedDevice, id: string): Promise<unknown[]> => {
  const items = (await device.call('GET', '/vault/items'))['items'] as { id: string; version: number }[];
  const path = `/vault/items/${id}`;
  const item = await device.raw('GET', path);
  const open = await device.raw('GET', `${path}/envelope`);
  return [items.find((i) => i.id === id)?.version, item.status, open.status];
};

test('daemon.vault_version_view: two openers see the shared version and only one sees its private replacement', async (t) => {
  const { d, other, threadId } = await withPaired(t, [says('Kept.'), says('Kept.')]);
  const owner = vaultOwner(d.phone, d.mac.vault);
  await owner.setUp();
  const { deviceId: forDevice, ...wrap } = owner.owner.letIn(other.id, new PairOfKeys().pub);
  const authority = d.phone.own({ kind: 'vault_device', ownerPub: owner.owner.pub, forDevice, ...wrap });
  await d.phone.change('POST', '/vault/device', { authority: authority as unknown as JsonObject });
  await d.ask(threadId, 'netflix.com sam@example.com / Trout77!x');
  const id = String(d.rows('SELECT id FROM vault_items')[0]?.['id']);
  await owner.choose(id, 'always');
  assert.deepEqual(await view(other, id), [1, 200, 200]);
  const own = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  await d.ask(own, 'netflix.com sam@example.com / Salmon88!y');
  assert.deepEqual(await view(d.phone, id), [2, 200, 200]);
  assert.deepEqual(await view(other, id), [undefined, 404, 404]);
  await assert.rejects(other.change('POST', `/vault/items/${id}/choice`, { choice: 'never' }), {
    code: 'not_found',
  });
  // A snapshot rebuilds the chips of older messages from the version in force.
  const chips = async (device: ScriptedDevice): Promise<string[]> =>
    (await device.snapshot()).messages
      .filter((m) => m.threadId === threadId)
      .flatMap((m) => (m.chips ?? []).map((c) => c.item));
  assert.deepEqual(await chips(d.phone), [id]);
  assert.deepEqual(await chips(other), []);
});

test('choice.version_events: live and replay keep each choice with its own version', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  const shared = x.g.thread();
  const own = x.g.thread({ privateTo: x.phone.id });
  await x.say(shared, 'netflix.com sam@example.com / Trout77!x');
  const id = x.items()[0]?.id ?? '';
  await mac.sync();
  await mac.connect();
  const after = mac.cursor;
  await x.choose(id, 'always');
  await x.say(own, 'netflix.com sam@example.com / Salmon88!y');
  await x.choose(id, 'always');
  await x.say(shared, 'netflix.com sam@example.com / Heron99!z');
  await x.choose(id, 'always');
  const head = x.g.host.store.head().seq;
  await until(() => mac.cursor >= head);
  await x.phone.sync();
  const changes = x.phone.applied().flatMap((e) => {
    if (e.type !== 'vault.changed' || e.payload.chip.item !== id) return [];
    if (e.payload.version === 2) assert.equal(e.threadId, own);
    return [{ seq: e.seq, version: e.payload.version }];
  });
  assert.deepEqual([...new Set(changes.map((e) => e.version))], [1, 2, 3]);
  const replay = (await mac.call('GET', `/sync?after=${after}&epoch=${mac.epoch}`)) as unknown as SyncPage;
  for (const events of [mac.applied(), replay.events]) {
    for (const { seq, version } of changes) {
      const event = events.find((e) => e.seq === seq);
      assert.equal(event?.type, version === 2 ? 'withheld' : 'vault.changed');
      if (version === 2) assert.deepEqual(event?.payload, {});
    }
  }
  assert.equal((await view(mac, id))[0], 3);
  x.g.host.store.tx((tx) => restoreVault(tx, 'restore', x.g.clock.now()));
  assert.deepEqual(await waiting(mac), [[id], undefined]);
});

test('choice.missing_source: a missing private message does not make the replacement shared', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  await x.say(x.g.thread(), 'netflix.com sam@example.com / Trout77!x');
  const id = x.items()[0]?.id ?? '';
  await x.choose(id, 'always');
  const own = x.g.thread({ privateTo: x.phone.id });
  const { messageId } = await x.say(own, 'netflix.com sam@example.com / Salmon88!y');
  await x.choose(id, 'always');
  await x.phone.sync();
  const change = x.phone.applied().find((e) => e.type === 'vault.changed' && e.payload.version === 2);
  assert.ok(change?.type === 'vault.changed');
  x.g.host.store.tx((tx) => {
    tx.prepare("UPDATE vault_takes SET source = 'missing' WHERE source = ?").run([messageId]);
    // A change from an earlier build had no thread on the event.
    tx.append({ type: 'vault.changed', payload: change.payload });
    restoreVault(tx, 'restore', x.g.clock.now());
  });
  assert.deepEqual(await waiting(x.phone), [[id], undefined]);
  assert.deepEqual(await view(mac, id), [undefined, 404, 404]);
  assert.deepEqual(await waiting(mac), [undefined, undefined]);
  await mac.sync();
  assert.ok(!mac.applied().some((e) => e.type === 'vault.changed' && e.payload.version === 2));
});

test('choice.pending_chip: a pending direct save still shows the private chip in force', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  const own = x.g.thread({ privateTo: x.phone.id });
  await x.say(own, 'netflix.com sam@example.com / Trout77!x');
  const id = x.items()[0]?.id ?? '';
  const saved = await x.phone.change('POST', '/secrets/vault', {
    item: {
      kind: 'login',
      space: 'work',
      site: 'https://netflix.com',
      fields: [
        { name: 'user', value: 'sam@example.com' },
        { name: 'password', value: 'Salmon88!y' },
      ],
    },
  });
  assert.deepEqual([itemOf(saved), saved['version'], x.items()[0]?.version], [id, 2, 1]);
  await x.phone.sync();
  await mac.sync();
  const change = x.phone.applied().find((e) => e.type === 'vault.changed' && e.payload.version === 2);
  assert.ok(change);
  assert.equal(mac.applied().find((e) => e.seq === change.seq)?.type, 'withheld');
});

test('choice.keep_ask: a stale signed version with the right count cannot clear a new reminder', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const first = await save(x.phone, 'made up 4417');
  const id = itemOf(first);
  await x.choose(id, 'always');
  const next = await save(x.phone, 'made up 4418');
  assert.deepEqual([itemOf(next), next['version']], [id, 2]);
  assert.deepEqual(await waiting(x.phone), [[id], [id]]);
  // The signer uses the next choice count, but still has the earlier version on screen.
  await assert.rejects(x.choose(id, 'ask', { version: Number(first['version']) }), { code: 'conflict' });
  assert.deepEqual(await waiting(x.phone), [[id], [id]]);
  await x.choose(id, 'ask');
  assert.deepEqual(await waiting(x.phone), [undefined, undefined]);
  await x.choose(id, 'always');
  for (const choice of ['ask', 'never'] as const) {
    const answer = await x.choose(id, choice, null);
    assert.equal((answer['item'] as unknown as VaultItem).choice, choice);
  }
});

test('daemon.vault_saved_version: a repeat returns the version of that save after another edit', async (t) => {
  const x = await wholeDaemon(t, []);
  const owner = vaultOwner(x.phone, x.mac.vault);
  await owner.setUp();
  const first = await save(x.phone, 'made up 4417');
  const id = itemOf(first);
  await owner.choose(id, 'always');
  const same = await save(x.phone, 'made up 4417');
  assert.equal(x.mac.vault.chosen.get(id)?.choice, 'always');
  const op = randomUUID();
  const second = await save(x.phone, 'made up 4418', op);
  await owner.choose(id, 'always');
  const third = await save(x.phone, 'made up 4419');
  const repeated = await save(x.phone, 'made up 4418', op);
  const now = (await x.phone.call('GET', `/vault/items/${id}`))['item'] as unknown as VaultItem;
  assert.deepEqual([now.version, now.choice], [3, 'ask']);
  const answers = [first, same, second, third, repeated];
  assert.ok(answers.every((a) => itemOf(a) === id));
  assert.deepEqual(
    answers.map((a) => a['version']),
    [1, 1, 2, 3, 2],
  );
});

for (const restore of [false, true])
  test(`choice.without_thread: the vault explains a ${restore ? 'restore' : 'new value'} until chosen`, async (t) => {
    const x = await vaultLab(t);
    await x.setUp();
    const id = itemOf(await save(x.phone, 'made up 4417'));
    await x.choose(id, 'always');
    assert.deepEqual(x.g.rows('SELECT id FROM threads WHERE archived_at IS NULL AND private_to IS NULL'), []);
    if (restore) x.g.host.store.tx((tx) => restoreVault(tx, 'restore', x.g.clock.now()));
    else assert.equal(itemOf(await save(x.phone, 'made up 4418')), id);
    assert.deepEqual(await waiting(x.phone), [[id], restore ? undefined : [id]]);
    await x.choose(id, 'never', null);
    assert.deepEqual(await waiting(x.phone), [undefined, undefined]);
  });

test('choice.private_renewal: the first private edit puts its reminder only in that talk', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  const shared = x.g.thread();
  const own = x.g.thread({ privateTo: x.phone.id });
  await x.say(shared, 'netflix.com sam@example.com / Trout77!x');
  const id = x.items()[0]?.id ?? '';
  await x.choose(id, 'always');
  await x.say(own, 'netflix.com sam@example.com / Salmon88!y');
  assert.deepEqual(await waiting(x.phone), [[id], [id]]);
  assert.deepEqual(await waiting(mac), [undefined, undefined]);
  const notices = x.g.rows(
    "SELECT id, thread_id FROM cards WHERE json_extract(body, '$.code') = 'vault_new_value'",
  );
  assert.deepEqual(
    notices.map((c) => c['thread_id']),
    [own],
  );
  await x.phone.answer(String(notices[0]?.['id']), { action: 'ack' });
  assert.deepEqual(await waiting(x.phone), [undefined, undefined]);
});
