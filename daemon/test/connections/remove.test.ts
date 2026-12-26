import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ConnectionsTest, connectionsStart } from '../support/connections-start.ts';
import { XinuError } from '../../src/errors.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { until } from '../support/model-lab.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const noticed = (x: ConnectionsTest): string => JSON.stringify(x.cards('notice').at(-1)?.body['text']);

test('remove.revoke: the access ends at the service, and nothing of it stays here', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.deepEqual([x.auth.google.alive(sam).length, x.auth.google.count.revocations], [0, 1]);
  assert.equal(x.keychain.secrets.size, 0);
  assert.deepEqual((await x.list()).accounts, []);
  assert.deepEqual(x.told.filter((y) => y.what === 'forget').length, 3);
  // The same account can come back.
  const again = await x.connect('google', x.auth.google, sam);
  assert.equal(again.words, 'working');
});

test('remove.revoke: a service without a way to end it is named to the owner', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('microsoft', x.auth.microsoft, sam);
  // Before the yes too, so that the sheet does not promise what nobody can do.
  assert.equal(
    v.stays,
    'The access is deleted here, but it still exists at Microsoft 365, because Microsoft 365 offers no way to end it from here; to end it yourself: open myapps.microsoft.com for a work account, or account.live.com/consent/Manage for a personal one, and remove Xinu Bot.',
  );
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.match(noticed(x), /^"Xinu Bot has forgotten Microsoft 365\. To end it at Microsoft 365 too: /);
  assert.equal(x.keychain.secrets.size, 0);
  // Its connectors let go of what they kept for it, as with a service that can be told.
  assert.equal(x.told.filter((y) => y.what === 'forget').length, 2);
});

for (const [how, second] of [
  ['the same program', 'own-1'],
  ['a program of its own', 'own-2'],
] as const)
  test(`remove.program: at a service that names nobody, beside a connection with ${how}`, async (t) => {
    const x = await connectionsStart(t);
    x.thread();
    const at = x.auth.mcpOwnApp;
    const { endsAll } = at.profile;
    at.profile.endsAll = true;
    t.after(() => void (at.profile.endsAll = endsAll));
    const add = async (space: string, program: string): Promise<string> => {
      at.clients.set(program, null);
      const { id } = await x.add('mcp_own_app', { space });
      await x.setUp(id, { client_id: program });
      assert.equal((await x.signIn(id, at, sam)).status, 'connected');
      return id;
    };
    const [one, two] = [await add('personal', 'own-1'), await add('work', second)];
    const isShared = second === 'own-1';
    const stays =
      'The access is deleted here, but it still exists at Own notes, because ending it could end another connection too; to end it yourself: open its settings.';
    assert.equal((await x.view(one)).stays, isShared ? stays : undefined);
    await x.route('DELETE /accounts/{id}', { params: { id: one } });
    await until('it is gone', () => x.row(one)['id'] === undefined);
    assert.equal(x.keychain.bundle(one), null);
    assert.deepEqual([at.count.revocations, at.alive(sam).length], isShared ? [0, 2] : [1, 1]);
    assert.equal((await x.check(two)).status, 'connected');
    if (isShared) assert.match(noticed(x), /has forgotten Own notes\. To end it at Own notes too: open its/);
    else assert.deepEqual(x.cards('notice'), []);
    // The last one has nobody beside it.
    assert.equal((await x.view(two)).stays, undefined);
    await x.route('DELETE /accounts/{id}', { params: { id: two } });
    await until('it is gone', () => x.row(two)['id'] === undefined);
    assert.equal(at.alive(sam).length, 0);
  });

test('remove.program: two people at one service each have an access that ends by itself', async (t) => {
  const x = await connectionsStart(t);
  const one = await x.connect('google', x.auth.google, sam);
  const two = await x.connect('google', x.auth.google, samAtWork, { space: 'work' });
  assert.deepEqual([(await x.view(one.id)).stays, two.stays], [undefined, undefined]);
  await x.route('DELETE /accounts/{id}', { params: { id: one.id } });
  await until('it is gone', () => x.row(one.id)['id'] === undefined);
  assert.deepEqual([x.auth.google.alive(sam).length, x.auth.google.alive(samAtWork).length], [0, 1]);
});

test('remove.helper_away: a Keychain that does not answer at first costs one try, and the access still ends', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  let isAway = true;
  x.keychain.meets = () =>
    isAway ? Promise.reject(new XinuError('tool_failed', 'Xinu Host does not answer')) : Promise.resolve();
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  await until('it waits for the next try', () => x.clock.due.includes(MINUTE));
  isAway = false;
  await x.clock.advance(MINUTE);
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.deepEqual([x.auth.google.alive(sam).length, x.auth.google.count.revocations], [0, 1]);
  assert.equal(x.keychain.secrets.size, 0);
});

test('remove.clock: Google is told with what does not run out, whatever the clock of this Mac says', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  // The access is over at Google, and this Mac does not know it.
  x.auth.google.expire();
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.equal(x.auth.google.alive(sam).length, 0);
});

test('remove.offline: after a day without an answer the secret goes, and the owner reads how to end the rest', async (t) => {
  const x = await connectionsStart(t);
  x.thread();
  const v = await x.connect('google', x.auth.google, sam);
  x.auth.google.down = true;
  const tried = (): number =>
    x.web.hits('oauth2.googleapis.com/revoke') + x.web.hits('oauth2.googleapis.com/token');
  let before = tried();
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  assert.equal((await x.view(v.id)).words, 'removing');
  await assert.rejects(x.port('connections').use(v.id, 'personal', (c) => c.token()));
  const steps = [1, 4, 10, 45, ...Array.from({ length: 23 }, () => 60)];
  for (const [i, minutes] of steps.entries()) {
    await until(`try ${i + 1}`, () => tried() > before);
    before = tried();
    await until('it waits for the next', () => x.clock.due.includes(minutes * MINUTE));
    // A new start tries at once and goes on where it was.
    if (i === 4) {
      await x.restart();
      await until('the try of the new start', () => tried() > before);
      before = tried();
      await until('it waits again', () => x.clock.due.includes(minutes * MINUTE));
    }
    assert.notEqual(x.keychain.bundle(v.id), null);
    await x.clock.advance(minutes * MINUTE);
  }
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.equal(x.keychain.secrets.size, 0);
  assert.match(noticed(x), /has forgotten Google\. To end it at Google too: /);
});

for (const seconds of [4, 6])
  test(`remove.refresh: a renewal that answers after ${seconds} seconds`, async (t) => {
    const x = await connectionsStart(t);
    const v = await x.connect('mcp_open', x.auth.mcpOpen, sam);
    const held = Promise.withResolvers<void>();
    x.auth.mcpOpen.beforeRenewal = () => held.promise;
    await x.clock.jump(2 * HOUR);
    const use = assert.rejects(x.port('connections').use(v.id, 'personal', (c) => c.token()));
    await until('the renewal is under way', () => x.auth.mcpOpen.count.renewals === 1);
    await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
    await until('the worker waits', () => x.clock.due.includes(5000));
    if (seconds === 6) {
      x.auth.mcpOpen.beforeRenewal = () => Promise.resolve();
      await x.clock.advance(6000);
      await until('it is gone', () => x.row(v.id)['id'] === undefined);
      held.resolve();
    } else {
      await x.clock.advance(4000);
      held.resolve();
      await until('it is gone', () => x.row(v.id)['id'] === undefined);
      assert.equal(x.auth.mcpOpen.alive(sam).length, 0);
    }
    await use;
    // Whatever came late was put nowhere.
    assert.equal(x.keychain.bundle(v.id), null);
    assert.deepEqual((await x.list()).accounts, []);
  });

test('remove: a sign-in under way ends with it', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const { url } = await x.open(v.id);
  await x.route('DELETE /accounts/{id}', { params: { id: v.id } });
  await assert.rejects(x.finish(v.id, x.auth.google.consent(url, { as: sam })));
  await until('it is gone', () => x.row(v.id)['id'] === undefined);
  assert.equal(x.keychain.secrets.size, 0);
});
