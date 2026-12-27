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
