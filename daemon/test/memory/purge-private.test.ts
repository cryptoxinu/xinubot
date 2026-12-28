import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import { privateDaemon } from '../support/private-daemon.ts';
import { says } from '../support/strangers.ts';

test('purge.private: a device can neither search for nor purge what a talk of another device alone has', async (t) => {
  const { d, other, open, own, says: ask, log } = await privateDaemon(t, [says('Noted.'), says('Noted.')]);
  assert.equal(await ask(own, 'The quokka ring is in the blue box.'), 'succeeded', log());
  assert.equal(await ask(open, 'The harvest begins on a Tuesday.'), 'succeeded', log());
  const message = (thread: string): string =>
    String(d.rows("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner'", thread)[0]?.['id']);
  const purge = (by: typeof other, ref: string): Promise<unknown> =>
    by.change('POST', '/memory/purge', {
      refs: [ref],
      authority: by.own({ kind: 'purge', refs: [ref] }) as unknown as JsonObject,
    });
  const [mine, shared] = [message(own), message(open)];
  const found = await other.call('GET', `/memory/search?places=1&refs=${mine}`);
  assert.doesNotMatch(JSON.stringify(found), /quokka|msg_/);
  await assert.rejects(purge(other, mine), { code: 'not_found' });
  assert.equal(message(own), mine, 'it is there still');
  const isGone = (thread: string) => (): boolean =>
    d.rows("SELECT id FROM messages WHERE thread_id = ? AND blocks LIKE '%the%'", thread).length === 0;
  await purge(other, shared);
  await until('the shared one is gone', isGone(open));
  await purge(d.phone, mine);
  await until('and then its own', isGone(own));
});

test('purge.private: a thing in the vault is purged by the devices that have it on their list', async (t) => {
  const replies = Array.from({ length: 3 }, () => says('Noted.'));
  const { d, other, open, own, says: ask, log } = await privateDaemon(t, replies);
  assert.equal(await ask(open, 'my netflix login is sam@example.com / Trout77!x'), 'succeeded', log());
  const item = String(d.rows('SELECT id FROM vault_items')[0]?.['id']);
  const listed = async (by: typeof other): Promise<boolean> =>
    JSON.stringify(await by.call('GET', '/vault/items')).includes(item);
  const purge = (by: typeof other, ref: string): Promise<unknown> =>
    by.change('POST', '/memory/purge', {
      refs: [ref],
      authority: by.own({ kind: 'purge', refs: [ref] }) as unknown as JsonObject,
    });
  assert.ok(await listed(other));
  // The newer one is from the private talk, so the item and what it says are for that device alone from here on.
  assert.equal(await ask(own, 'my netflix login is sam@example.com / Heron88!y'), 'succeeded', log());
  assert.equal(d.rows('SELECT version FROM vault_items WHERE id = ?', item)[0]?.['version'], 2);
  assert.deepEqual([await listed(other), await listed(d.phone)], [false, true]);
  for (const ref of [item, `vlv:${item}:2`]) await assert.rejects(purge(other, ref), { code: 'not_found' });
  await purge(d.phone, item);
  await until('it is gone', () => d.rows("SELECT 1 FROM vault_items WHERE state <> 'removed'").length === 0);
});
