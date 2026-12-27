import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { ScriptedClients, until } from '../support/scripted-client.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { vaultLab } from '../support/vault-lab.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const VALUE = 'quillmast7';

test('show.on_device: a value that the phone shows is in no request, log, event or row, and only a device that approves gets the envelope', async (t) => {
  const x = await wholeDaemon(t, [{ events: [{ text: 'Noted.' }, { stop: 'end' }] }]);
  const { phone } = x;
  const owner = vaultOwner(phone, x.mac.vault);
  await phone.sync();
  await phone.connect();
  await owner.setUp();
  await x.ask(await x.thread(), `the wifi password at the cabin is ${VALUE}`);
  const { items } = await phone.call('GET', '/vault/items');
  const [item] = items as { id: string }[];
  const at = `/vault/items/${item?.id ?? ''}`;

  assert.equal((await owner.open(item?.id ?? ''))['password'], VALUE);
  const answers = await Promise.all(
    [at, `${at}/envelope`, '/vault/items', '/snapshot'].map((path) => phone.raw('GET', path)),
  );
  for (const a of answers) assert.equal(a.status, 200);
  // Who opened it and when is in the log of what was done.
  const told = x.rows("SELECT body FROM audit_log WHERE kind = 'vault'").map((r) => String(r['body']));
  assert.ok(told.some((b) => b.includes('"what":"opened"') && b.includes(phone.id)));
  await until(() => phone.cursor >= x.store.head().seq, 'the mirror');
  const places = new Map<string, Buffer | string>([
    ...filesIn(x.root),
    ...withTables(x.root, ({ tables }) => tables),
    ['the log', x.lines.join('')],
    ['the calls to Xinu Host', JSON.stringify(x.mac.calls)],
    ['the mirror', JSON.stringify([phone.applied(), phone.frames(), phone.state(), phone.snapshots])],
    ...answers.map((a, i): [string, Buffer] => [`answer ${i}`, Buffer.from(a.bytes)]),
  ]);
  assert.deepEqual(finds(VALUE, places), []);
  assert.deepEqual(finds(owner.owner.secret, places), []);

  // A program of the owner, and a phone that was taken away.
  const clients = new ScriptedClients(t, { port: x.port, clock: systemClock }, 2);
  const cli = await clients.device('cli').pair(x.host.port('pairing').begin().qr);
  assert.equal((await cli.raw('GET', `${at}/envelope`)).status, 403);
  const second = await clients.device('phone').pair(x.host.port('pairing').begin().qr);
  const refused = await second.raw('GET', `${at}/envelope`);
  assert.deepEqual([refused.status >= 400, refused.body['code']], [true, 'needs_device']);
  const lines = x.lines.length;
  await second.change('POST', `/devices/${phone.id}/revoke`).catch(() => undefined);
  await phone.change('POST', `/devices/${phone.id}/revoke`).catch(() => undefined);
  const late: JsonObject = (await phone.raw('GET', `${at}/envelope`)).body;
  assert.equal(late['code'], 'device_revoked', x.lines.slice(lines).join(''));
});

test('show.private_talk: what comes from a talk that is private to one device is in the vault of that device alone', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  const threadId = x.g.thread({ privateTo: x.phone.id });
  // One from the chat, one from under the lock in the same talk, and one that everybody may know of.
  await x.say(threadId, `the wifi password at the cabin is ${VALUE}`);
  await x.phone.change('POST', '/secrets/vault', {
    words: { threadId, before: 'the lantern is ', secret: 'behind the third heron', after: '' },
  });
  const hidden = x.items().map((i) => i.id);
  assert.equal(hidden.length, 2);
  await x.say(x.g.thread(), 'my netflix login is sam@example.com / Trout77!x');
  const listed = async (d: typeof mac): Promise<string[]> =>
    ((await d.call('GET', '/vault/items'))['items'] as { id: string }[]).map((i) => i.id);
  const [open] = x.items().filter((i) => !hidden.includes(i.id));
  assert.deepEqual(await listed(mac), [open?.id]);
  assert.deepEqual((await listed(x.phone)).toSorted(), [...hidden, open?.id ?? ''].toSorted());
  for (const id of hidden)
    for (const at of [`/vault/items/${id}`, `/vault/items/${id}/envelope`])
      assert.equal((await mac.raw('GET', at)).status, 404, at);
});
