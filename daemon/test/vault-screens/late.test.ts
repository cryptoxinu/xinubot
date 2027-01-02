import assert from 'node:assert/strict';
import { test } from 'node:test';
import { vaultLab } from '../support/vault-lab.ts';

const TEXT = 'my netflix login is sam@example.com / Trout77!x ok?';
const MINUTES = 60_000;

test('put_back.late: after 10 minutes the phone opens what the owner had written and brings it, and the item goes', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const threadId = x.g.thread();
  const { messageId } = await x.say(threadId, TEXT);
  const [item] = x.items();
  assert.ok(item !== undefined);
  await x.g.clock.advance(11 * MINUTES);
  x.mac.vault.restart();
  const at = `/vault/items/${item.id}/put-back`;
  await assert.rejects(x.phone.change('POST', at, { messageId }), { code: 'needs_device' });

  // The words have to fit the places, and a device that opens nothing gets none.
  for (const words of [[], ['a', 'b', 'c', 'd']])
    await assert.rejects(x.phone.change('POST', at, { messageId, words }), { code: 'invalid_argument' });
  const mac = await x.add('mac');
  const asked = `/vault/items/${item.id}/words?messageId=${messageId}`;
  await assert.rejects(mac.call('GET', asked), { code: 'needs_device' });
  assert.ok(!JSON.stringify(await x.phone.call('GET', asked)).includes('Trout77!x'));

  await x.putBackLate(item.id, { messageId });
  assert.equal(x.text(messageId), TEXT);
  assert.equal(x.items()[0]?.state, 'removed');
  assert.deepEqual(x.mac.vault.forgets, [item.id]);
  const opened = x.g.rows("SELECT body FROM audit_log WHERE kind = 'vault'").map((r) => String(r['body']));
  assert.equal(opened.filter((b) => b.includes('"opened"')).length, 2, 'each look stands in the log');
});

test('put_back.late: what stands in a talk that is private to one device gives another one no words', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  const secret = x.g.thread({ privateTo: x.phone.id });
  const { messageId } = await x.say(secret, TEXT);
  const [item] = x.items();
  assert.ok(item !== undefined);
  const shared = x.g.thread();
  const at = `/vault/items/${item.id}`;
  // Until the helper can compare the two, the new version only waits beside the private one.
  await x.say(shared, TEXT);
  assert.equal(x.items()[0]?.state, 'pending_same');
  assert.equal((await mac.raw('GET', at)).status, 404);
  await x.choose(item.id, 'always');
  const repeat = await x.say(shared, TEXT);
  assert.deepEqual(x.g.rows('SELECT version, how FROM vault_takes WHERE source = ?', repeat.messageId), [
    { version: 1, how: 'same' },
  ]);
  assert.equal((await mac.raw('GET', at)).status, 200);
  assert.equal((await mac.raw('GET', `${at}/words?messageId=${messageId}`)).status, 404);
});
