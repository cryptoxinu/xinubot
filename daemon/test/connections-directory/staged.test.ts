import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { over } from '../support/connections-start.ts';
import { keyEntry } from '../support/directory.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { McpTest } from '../support/mcp-start.ts';
import { words } from '../support/mcp-start.ts';
import { NOTHING, NOW, lab, leftBy } from '../support/directory-lab.ts';
import { until } from '../support/model-lab.ts';

const TOOL = 'mcp:example-tasks:find_tasks';
const KEY = 'the-key-of-the-owner-4';

/** Nothing was ever given to the Keychain, not even for a moment. */
const keptNothing = (x: McpTest): void => {
  assert.deepEqual([...x.keychain.secrets.keys()], []);
  assert.deepEqual(
    x.keychain.wrote.filter((call) => !call.startsWith('system.secret_delete')),
    [],
  );
};

for (const kind of ['oauth', 'key'] as const)
  test(`directory.staged: the access is stored once the owner has signed, and not before (${kind})`, async (t) => {
    const { x, s, desk, add, signIn } = await lab(t, ...(kind === 'key' ? [keyEntry(NOW)] : []));
    const { id } = await add();
    if (kind === 'oauth') await signIn(id);
    else {
      [s.instead, s.token] = [null, KEY];
      await x.enter(id, { 'headers.Authorization': KEY });
      keptNothing(x);
      assert.equal((await x.check(id)).status, 'connected');
      await x.rest();
    }
    keptNothing(x);
    const secrets = kind === 'key' ? [KEY] : desk.auth.secrets();
    assert.ok(secrets.length > 0);
    for (const secret of secrets) assert.equal(x.written().includes(secret), false);
    const waiting = await x.view(id);
    assert.deepEqual([waiting.words, waiting.next], ['not_finished', 'signature']);
    assert.notEqual(waiting.pendingId, undefined);

    await x.sign(id);
    assert.equal(Object.keys(x.keychain.bundle(id)?.slots ?? {}).length, 1);
    assert.equal(x.keychain.bundle(id)?.entered, undefined);
    assert.equal((await x.view(id)).words, 'working');
    assert.match(words(await x.call(await x.atWork(), TOOL, { q: 'paint' })), /is done/);
  });

test('directory.staged: a second sign-in before the signature takes the place of the first, which is ended', async (t) => {
  const { x, desk, add, signIn } = await lab(t);
  const { id } = await add();
  await signIn(id);
  await signIn(id);
  assert.equal(desk.auth.alive(sam).length, 1);
  keptNothing(x);
  await x.sign(id);
  assert.equal((await x.view(id)).words, 'working');
  assert.match(words(await x.call(await x.atWork(), TOOL, { q: 'paint' })), /is done/);
});

test('directory.staged: when the key store takes nothing at the signature, nothing is signed and the access is ended', async (t) => {
  const { x, desk, add, signIn } = await lab(t);
  const { id } = await add();
  await signIn(id);
  x.keychain.meets = (method) =>
    method === 'system.secret_store'
      ? Promise.reject(new XinuError('tool_failed', 'Xinu Host does not answer'))
      : Promise.resolve();
  await x.sign(id);
  assert.equal(desk.auth.alive(sam).length, 0);
  assert.deepEqual(await leftBy(x), { accounts: 1, secrets: 0, signed: 0, offered: 0 });
  assert.equal((await x.view(id)).next, 'sign_in');
  x.keychain.meets = () => Promise.resolve();
  await signIn(id);
  await x.sign(id);
  assert.match(words(await x.call(await x.atWork(), TOOL, { q: 'paint' })), /is done/);
});

const HOUR = 60 * 60_000;
test('directory.staged: after the hour no signature counts, also when no timer has come yet', async (t) => {
  const { x, desk, add, signIn } = await lab(t);
  const { id } = await add();
  await signIn(id);
  // The Mac slept: the time of day has gone on, and nothing that waits for it has run.
  x.clock.set(HOUR);
  await assert.rejects(x.sign(id), over);
  await x.gone();
  await until('the access has ended', () => desk.auth.alive(sam).length === 0);
  keptNothing(x);
  assert.deepEqual(await leftBy(x), NOTHING);
});

test('directory.staged: a moment before the hour is over the signature counts', async (t) => {
  const { x, add, signIn } = await lab(t);
  const { id } = await add();
  await signIn(id);
  x.clock.set(HOUR - 60_000);
  await x.sign(id);
  assert.equal((await x.view(id)).words, 'working');
});

const told = (x: McpTest) => x.cards('notice').filter((c) => c.body['code'] === 'connection_forgotten');
for (const how of ['no', 'again'] as const)
  test(`directory.staged: a daemon that dies before the service has ended the access tells the owner (${how})`, async (t) => {
    const { x, desk, add, signIn } = await lab(t);
    x.thread();
    const { id } = await add();
    await signIn(id);
    desk.auth.beforeRevocation = () => new Promise(() => undefined);
    if (how === 'no') await x.decline(id);
    else await x.open(id);
    await until('the service is asked', () => desk.auth.count.revocations === 1);
    assert.deepEqual(told(x), []);
    await x.restart();
    await until('the owner is told', () => told(x).length === 1);
    if (how === 'no') await x.gone();
    // Once is enough.
    await x.restart();
    assert.equal(told(x).length, 1);
  });

test('directory.staged: the owner is told when the service does not end the access', async (t) => {
  const { x, desk, add, signIn } = await lab(t);
  x.thread();
  const { id } = await add();
  await signIn(id);
  x.web.set('auth.example.com/revoke', { status: 503 });
  await x.decline(id);
  await x.gone();
  await until('the owner is told', () => told(x).length === 1);
  assert.equal(desk.auth.alive(sam).length, 1);
});
