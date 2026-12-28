import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject, VaultItem } from '@xinu/proto';
import { restoreVault } from '../../src/vault/restore.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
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
