import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { type ConnectionsTest, connectionsStart } from '../support/connections-start.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';

// A service or a helper that is slow, and what the owner does meanwhile.

const DAY = 24 * 60 * 60_000;
const APP = { redirect: { kind: 'app_scheme' } };
const tokensOf = (x: ConnectionsTest, id: string) =>
  Object.values(x.keychain.bundle(id)?.slots ?? {})[0]?.tokens;

test('start.slow_service: a service that hangs while the daemon starts keeps nobody from the page', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  x.clock.set(DAY);
  const held = Promise.withResolvers<void>();
  t.after(() => void held.resolve());
  x.auth.google.beforeRenewal = () => held.promise;
  await x.restart();
  await until('the renewal is under way', () => x.auth.google.count.renewals === 1);
  await x.clock.advance(11_000);
  assert.deepEqual(
    x.health().filter((h) => h.module === 'connections'),
    [{ module: 'connections', state: 'ready' }],
  );
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  assert.equal((await x.view(v.id)).words, 'paused');
});

test('flow.own_attempt: an old answer that fails does not end the sign-in that was begun after it', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('mcp_open');
  const at = x.auth.mcpOpen;
  const held = Promise.withResolvers<void>();
  let isAsked = false;
  at.beforeExchange = () => ((isAsked = true), held.promise);
  const old = x.finish(id, at.consent((await x.open(id, APP)).url, { as: sam }));
  await until('the first is on its way', () => isAsked);
  const { url } = await x.open(id, APP);
  at.refuses = { error: 'invalid_grant' };
  held.resolve();
  await assert.rejects(old);
  at.refuses = null;
  assert.equal((await x.finish(id, at.consent(url, { as: sam }))).status, 'connected');
});

test('flow.half: a sign-in that is open is not cleared away, whatever the clock says', async (t) => {
  const x = await connectionsStart(t);
  const { id } = await x.add('mcp_open');
  const { url } = await x.open(id, APP);
  x.clock.set(8 * DAY);
  await x.port('connections').tidy();
  assert.equal((await x.finish(id, x.auth.mcpOpen.consent(url, { as: sam }))).status, 'connected');
});

test('flow.half: what was signed in while the old tries were cleared away keeps its secret', async (t) => {
  const x = await connectionsStart(t);
  const [first, second] = [await x.add('lists'), await x.add('mcp_open')];
  x.clock.set(8 * DAY);
  const held = Promise.withResolvers<void>();
  let isHeld = false;
  x.keychain.meets = (method, name) => {
    if (method !== 'system.secret_delete' || !name.endsWith(first.id)) return Promise.resolve();
    isHeld = true;
    return held.promise;
  };
  const tidied = x.port('connections').tidy();
  await until('the first is being cleared away', () => isHeld);
  await x.signIn(second.id, x.auth.mcpOpen, sam);
  held.resolve();
  await tidied;
  assert.deepEqual(
    (await x.list()).accounts.map((v) => [v.id, v.words]),
    [[second.id, 'working']],
  );
  assert.equal((await x.check(second.id)).status, 'connected');
});

for (const point of ['the exchange', 'the proof'])
  test(`flow.removed_meanwhile: a first sign-in that is removed during ${point} leaves no access behind`, async (t) => {
    const x = await connectionsStart(t);
    const { id } = await x.add('mcp_open');
    const held = Promise.withResolvers<void>();
    let isAsked = false;
    const wait = (): Promise<void> => ((isAsked = true), held.promise);
    if (point === 'the proof') x.waits.proof = wait;
    else x.auth.mcpOpen.beforeExchange = wait;
    const done = assert.rejects(x.signIn(id, x.auth.mcpOpen, sam));
    await until('it is under way', () => isAsked);
    await x.route('DELETE /accounts/{id}', { params: { id } });
    await until('the row is gone', () => x.row(id)['id'] === undefined);
    held.resolve();
    await done;
    assert.deepEqual([x.auth.mcpOpen.alive(sam).length, x.keychain.bundle(id)], [0, null]);
  });

test('slot.repair: the tidying of a start keeps what was signed in meanwhile, and runs once', async (t) => {
  const x = await connectionsStart(t);
  x.keys.keys.set('k', sam);
  const first = await x.add('lists');
  await x.enter(first.id, { key: 'k' });
  await x.check(first.id);
  const second = await x.connect('google', x.auth.google, samAtWork, { space: 'work' });
  const held = Promise.withResolvers<void>();
  let asked = 0;
  x.keychain.meets = (method, name) => {
    if (method !== 'system.secret_get' || !name.endsWith(first.id)) return Promise.resolve();
    asked += 1;
    return held.promise;
  };
  const c = x.port('connections');
  const both = Promise.all([c.repair(), c.repair()]);
  await until('the first is looked at', () => asked > 0);
  await x.signIn(second.id, x.auth.google, samAtWork);
  held.resolve();
  await both;
  assert.equal(asked, 1);
  assert.deepEqual(Object.keys(x.keychain.bundle(second.id)?.slots ?? {}), ['2']);
  assert.equal((await x.check(second.id)).status, 'connected');
});

test('renew.not_stored: a new token that the Keychain did not take is used, and stored as soon as it does', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
  const spent = tokensOf(x, v.id)?.refresh;
  let isAway = true;
  x.keychain.meets = (method) =>
    isAway && method === 'system.secret_store'
      ? Promise.reject(new XinuError('tool_failed', 'Xinu Host does not answer'))
      : Promise.resolve();
  const read = (): Promise<string> => x.port('connections').use(v.id, 'personal', (c) => c.token());
  x.clock.set(DAY);
  await x.clock.jump(59 * 60_000);
  const access = await read();
  assert.equal(x.auth.mcpOpen.count.renewals, 1);
  await x.job('connections.renew');
  assert.deepEqual([tokensOf(x, v.id)?.refresh, (await x.view(v.id)).words], [spent, 'working']);
  // Its time runs out before the Keychain is back: nothing is renewed from a token that could be lost.
  await x.clock.jump(2 * 60 * 60_000);
  await assert.rejects(read());
  assert.equal(x.auth.mcpOpen.count.renewals, 1);
  isAway = false;
  await x.job('connections.renew');
  assert.notEqual(tokensOf(x, v.id)?.refresh, spent);
  assert.notEqual(await read(), access);
  await x.restart();
  assert.equal((await x.check(v.id)).status, 'connected');
  assert.deepEqual(x.cards('sign_in'), []);
});

test('renew.not_stored: a removal ends the token that is only in memory', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
  x.keychain.meets = (method) =>
    method === 'system.secret_store'
      ? Promise.reject(new XinuError('tool_failed', 'Xinu Host does not answer'))
      : Promise.resolve();
  await x.clock.jump(55 * 60_000);
  await x.job('connections.renew');
  // The access that the Keychain holds is over by then.
  await x.clock.jump(10 * 60_000);
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.equal(x.auth.mcpOpen.alive(sam).length, 0);
  assert.equal(x.keychain.secrets.size, 0);
});

test('flow.issuer: Google may write itself without https in the id token, and nobody else', async (t) => {
  const x = await connectionsStart(t);
  for (const [service, iss] of [
    ['google', 'accounts.google.com'],
    ['microsoft', 'login.microsoftonline.com'],
  ] as const) {
    const { profile } = x.auth[service];
    const before = profile.claims?.bind(profile);
    if (before === undefined) assert.fail('it says nothing of the person');
    profile.claims = (p, client) => ({ ...before(p, client), iss });
    t.after(() => void (profile.claims = before));
    const signed = x.connect(service, x.auth[service], sam);
    if (service === 'google') assert.equal((await signed).words, 'working');
    else await assert.rejects(signed);
  }
});
