import assert from 'node:assert/strict';
import { type TestContext, describe, test } from 'node:test';
import type { JsonObject, VaultEnvelope, VaultItem, VaultWrap } from '@xinu/proto';
import { KINDS, type Kind } from '../../src/vault/kinds.ts';
import { live, rowsOf } from '../support/lived.ts';
import { textOf } from '../support/fake-vault.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';
import { vaultOwner } from '../support/vault-owner.ts';

const WIFI = 'the wifi password at the cabin is quillmast7';
const ASK = { places: [], everyBot: true, bots: [] };

const listed = async (x: VaultLab): Promise<VaultItem[]> =>
  (await x.phone.call('GET', '/vault/items'))['items'] as unknown as VaultItem[];

/** A vault that is set up, with one item. */
async function ready(t: TestContext): Promise<{ x: VaultLab; id: string }> {
  const x = await vaultLab(t);
  await x.setUp();
  await x.say(x.g.thread(), WIFI);
  return { x, id: x.items()[0]?.id ?? '' };
}
const wrapIn = (x: VaultLab): unknown => x.g.rows('SELECT host_wrap FROM vault_versions')[0]?.['host_wrap'];

test('choice.starts_ask: every kind starts at "Ask me", and every kind can be on "Always"', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const { secret, plain } = KINDS[kind];
    const fields = [{ name: secret[0] ?? plain[0] ?? '', value: `made up ${kind} 4417` }];
    await x.phone.change('POST', '/secrets/vault', {
      item: { kind, title: `A ${kind}`, fields, space: 'personal' },
    });
  }
  const items = await listed(x);
  assert.deepEqual(new Set(items.map((i) => i.kind)), new Set(Object.keys(KINDS)));
  for (const i of items) {
    assert.deepEqual([i.kind, i.choice, i.everyBot, i.places], [i.kind, 'ask', true, []]);
    await x.choose(i.id, 'always');
  }
  assert.ok((await listed(x)).every((i) => i.choice === 'always'));
});

test('choice.always_signed: "Always" is what the owner signed for this item, and no row can say it', async (t) => {
  const { x, id } = await ready(t);
  await assert.rejects(x.choose(id, 'always', null), { code: 'needs_approval' });
  const signed = await x.signChoice(id, 'always');
  const post = (item: string, authority: object): Promise<JsonObject> =>
    x.phone.change('POST', `/vault/items/${item}/choice`, { authority: authority as JsonObject });
  await assert.rejects(
    post(id, { ...signed, body: signed.body.replace('"everyBot":true', '"everyBot":false') }),
    {
      code: 'bad_signature',
    },
  );
  await assert.rejects(x.choose(id, 'always', { version: 2 }), { code: 'conflict' });
  await x.say(x.g.thread(), 'the alarm code is 447182');
  const other = x.items().find((i) => i.id !== id)?.id ?? '';
  await assert.rejects(post(other, signed), { code: 'approval_mismatch' });
  assert.equal(x.mac.vault.chosen.size, 0);

  // The database is changed by hand: the daemon says "Ask me", and Xinu Host never heard of it.
  x.g.host.store.tx((tx) => tx.prepare("UPDATE vault_items SET choice = 'always' WHERE id = ?").run([id]));
  assert.equal((await listed(x)).find((i) => i.id === id)?.choice, 'ask');
  // The signature of another item does not carry over either.
  await x.choose(other, 'always', { places: [{ kind: 'command', prefix: ['gh'] }] });
  x.g.host.store.tx((tx) =>
    tx
      .prepare(
        `UPDATE vault_items SET (choice, choice_body, choice_key_id, choice_signature) =
           (SELECT choice, choice_body, choice_key_id, choice_signature FROM vault_items WHERE id = ?) WHERE id = ?`,
      )
      .run([other, id]),
  );
  const now = await listed(x);
  assert.equal(now.find((i) => i.id === id)?.choice, 'ask');
  const its = now.find((i) => i.id === other);
  assert.deepEqual([its?.choice, its?.places], ['always', [{ kind: 'command', prefix: ['gh'] }]]);
  assert.equal(x.mac.vault.chosen.get(id), undefined);
  // Nor is one taken in under another item's name, before Xinu Host even hears of it.
  const swapped = await x.signChoice(other, 'always');
  const calls = x.mac.calls.length;
  await assert.rejects(post(id, swapped), { code: 'approval_mismatch' });
  assert.equal(x.mac.calls.length, calls);

  // A signature counts once, so an old one brings nothing back.
  await x.choose(id, 'never', null);
  const again = await x.signChoice(id, 'ask');
  await post(id, again);
  await x.choose(id, 'never', null);
  await assert.rejects(post(id, again), { code: 'conflict' });
  assert.equal((await listed(x)).find((i) => i.id === id)?.choice, 'never');
});

test('choice.back_at_once: after "Ask me" Xinu Host holds no way in and the item has a new key', async (t) => {
  const { x, id } = await ready(t);
  assert.equal(wrapIn(x), null);
  await x.choose(id, 'always');
  const wrap = JSON.parse(String(wrapIn(x))) as VaultWrap;
  const [row] = x.g.rows('SELECT envelope FROM vault_versions');
  const before = JSON.parse(String(row?.['envelope'])) as VaultEnvelope;
  assert.equal(x.mac.vault.read(before, wrap)['password'], 'quillmast7');

  await x.phone.connect();
  const answer = await x.choose(id, 'ask', null);
  assert.equal((answer['item'] as unknown as VaultItem).choice, 'ask');
  assert.equal(wrapIn(x), null);
  const after = JSON.parse(
    String(x.g.rows('SELECT envelope FROM vault_versions')[0]?.['envelope']),
  ) as VaultEnvelope;
  assert.notEqual(textOf(after.owner), textOf(before.owner));
  assert.throws(() => x.mac.vault.read(after, wrap));
  assert.equal((await x.open(id))['password'], 'quillmast7');
  // The next version has no way in for the Mac.
  await x.say(x.g.thread(), 'the wifi password at the cabin is quillmast8');
  assert.deepEqual(
    new Set(x.g.rows('SELECT host_wrap FROM vault_versions').map((v) => v['host_wrap'])),
    new Set([null]),
  );
  assert.ok(x.g.rows("SELECT body FROM audit_log WHERE kind = 'vault'").length > 2);
});

test('choice.back_at_once: what is asked about or shut can be made narrower or wider in its places at once', async (t) => {
  const { x, id } = await ready(t);
  const change = (body: JsonObject): Promise<JsonObject> =>
    x.phone.change('POST', `/vault/items/${id}/choice`, body);
  const place = { kind: 'site', origin: 'https://shop.example' };
  await change({ choice: 'ask', places: [place], everyBot: false, bots: ['primary'] });
  const [item] = await listed(x);
  assert.deepEqual(
    [item?.choice, item?.places, item?.everyBot, item?.bots],
    ['ask', [place], false, ['primary']],
  );
  // "Always" for one bot, for fewer places at once, and for more only with a signature.
  await x.choose(id, 'always', { places: [place], everyBot: false, bots: ['primary'] });
  await change({ choice: 'never' });
  await assert.rejects(change({ choice: 'ask' }), { code: 'needs_approval' });
  await assert.rejects(change({ choice: 'ask', authority: {} }), { code: 'invalid_argument' });
});

describe('the started daemon', { concurrency: 2 }, () => {
  for (const point of ['vault.choice_noted:1', 'vault.choice_held:1', 'before_accept_commit:1']) {
    void test(`choice.back_at_once: killed at ${point}, the item is never left open`, async (t) => {
      const x = await live(t);
      const owner = vaultOwner(x.phone, x.vault());
      const first = await x.start();
      await owner.setUp();
      await x.phone.send(x.threadId, WIFI);
      const item = async (): Promise<VaultItem> => {
        const { items } = await x.phone.call('GET', '/vault/items');
        return (items as unknown as VaultItem[])[0] as VaultItem;
      };
      const { id } = await item();
      await owner.choose(id, 'always', ASK);
      await x.end(first);

      const killed = await x.start(point);
      const clientOpId = 'op-of-the-choice';
      const choose = (): Promise<JsonObject> =>
        x.phone.call('POST', `/vault/items/${id}/choice`, { clientOpId, choice: 'ask' });
      await assert.rejects(choose());
      assert.equal((await killed.ended).signal, 'SIGKILL');

      // The app has not sent it again yet, and the item says "Ask me" and is closed.
      const last = await x.start();
      assert.equal((await item()).choice, 'ask');
      await choose();
      assert.equal((await owner.open(id))['password'], 'quillmast7');
      assert.notEqual(x.vault().chosen.get(id)?.choice, 'always');
      await x.end(last);
      assert.deepEqual(rowsOf(x.data, 'SELECT choice, choice_body FROM vault_items'), [
        { choice: 'ask', choice_body: null },
      ]);
      assert.deepEqual(rowsOf(x.data, 'SELECT host_wrap FROM vault_versions'), [{ host_wrap: null }]);
    });

    void test(`choice.always_signed: killed at ${point}, "Always" holds once the app has sent it again`, async (t) => {
      const x = await live(t);
      const owner = vaultOwner(x.phone, x.vault());
      const first = await x.start();
      await owner.setUp();
      await x.phone.send(x.threadId, WIFI);
      const { items } = await x.phone.call('GET', '/vault/items');
      const id = (items as { id: string }[])[0]?.id ?? '';
      const authority = (await owner.signChoice(id, 'always')) as unknown as JsonObject;
      await x.end(first);

      const killed = await x.start(point);
      const body = { clientOpId: 'op-of-the-choice', authority };
      await assert.rejects(x.phone.call('POST', `/vault/items/${id}/choice`, body));
      assert.equal((await killed.ended).signal, 'SIGKILL');
      const last = await x.start();
      await x.phone.call('POST', `/vault/items/${id}/choice`, body);
      await x.end(last);
      const [row] = rowsOf(
        x.data,
        'SELECT i.choice, v.envelope, v.host_wrap FROM vault_items i JOIN vault_versions v ON v.item_id = i.id',
      );
      assert.equal(row?.['choice'], 'always');
      const read = x
        .vault()
        .read(
          JSON.parse(String(row['envelope'])) as VaultEnvelope,
          JSON.parse(String(row['host_wrap'])) as VaultWrap,
        );
      assert.equal(read['password'], 'quillmast7');
    });
  }
});
