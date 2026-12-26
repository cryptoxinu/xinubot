import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectionsModule } from '../../src/connections/module.ts';
import {
  descriptorNamed,
  faultsOf,
  guardNames,
  refuseOrphans,
  registerConnection,
  registerConnectionSource,
  registerSuite,
} from '../../src/connections/registry.ts';
import { consentAddress } from '../../src/connections/oauth.ts';
import { openDescriptors } from '../../src/lookups/services.ts';
import { googleSuite } from '../../src/connections/suites/google.ts';
import type { ConnectionDescriptor } from '../../src/connections/types.ts';
import { Tools } from '../../src/tools/registry.ts';
import { connectionsStart, over, refused } from '../support/connections-start.ts';
import { sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { fakeModule, fakeStart } from '../support/fake-start.ts';
import { codeIs } from '../support/temp-store.ts';

const missing = (e: unknown): boolean => (e as { code?: string }).code === 'not_found';
const bare: ConnectionDescriptor = {
  ...{ id: 'plain', name: 'Plain', group: 'other', accountKind: 'mcp', route: 'built_in', signIn: 'none' },
  can: { reads: ['Read'], asks: [] },
  removeBy: 'do nothing.',
  identity: () => Promise.resolve(null),
  proof: () => Promise.resolve({ account: 'x', item: 'x' }),
  health: () => Promise.resolve(null),
};

test('registry.complete: everything that is registered here is whole, and each hole is named', async (t) => {
  const x = await connectionsStart(t);
  assert.deepEqual(faultsOf(['mail', 'calendar', 'slack', 'mcp']), { orphans: [], faults: [] });
  assert.match(faultsOf(['home']).faults.join(), /the kind home have no descriptor/);
  // One entry for a suite and none for its parts; nothing of a connector but its descriptor.
  const { services } = await x.list();
  assert.ok(!services.some((s) => s.id === 'google_mail'));
  assert.deepEqual(
    services.filter((s) => s.group === 'suite').map((s) => s.parts?.length),
    [3, 2],
  );
});

test('registry.complete: a descriptor without one of its parts is found', (t) => {
  const f = fakeStart(t);
  const lame = {
    ...bare,
    id: 'lame',
    signIn: 'oauth',
    redirect: 'loopback',
    registration: 'nowhere',
  } as const;
  return f
    .start([
      fakeModule('some', {
        wire() {
          registerConnection(bare);
          registerConnection({
            ...lame,
            proof: undefined,
            removeBy: undefined,
          } as unknown as ConnectionDescriptor);
        },
      }),
    ])
    .then(() => {
      assert.deepEqual(faultsOf().faults, [
        'lame has no proof',
        'lame has no oauth',
        'lame has no granted',
        'lame has no removeBy',
        'lame has no guide nowhere',
      ]);
    });
});

test('registry.sources: what a source offers never leads to a service that is built in', async (t) => {
  const of = (id: string, more: Partial<ConnectionDescriptor> = {}): ConnectionDescriptor => ({
    ...bare,
    ...{ id, name: `The other ${id}`, ...more },
  });
  const x = await connectionsStart(t, {
    more: () =>
      registerConnectionSource('mcp', {
        list: () => [
          ...[of('slack'), of('google'), of('models', { group: 'models' }), of('mcp.Bad name')],
          ...[of('mcp.maker', { group: 'models' }), of('mcp.wiki'), of('mcp.wiki', { name: 'A second' })],
        ],
        get: () => null,
      }),
  });
  const { services } = await x.list();
  const ids = services.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(
    services.filter((s) => s.name.startsWith('The other') || s.name === 'A second').map((s) => s.id),
    ['mcp.wiki'],
  );
  assert.equal(descriptorNamed('slack')?.name, 'Slack');
  assert.equal(descriptorNamed('google'), undefined);
  assert.equal(descriptorNamed('mcp.maker'), undefined);
  assert.deepEqual(faultsOf().faults, [
    ...['slack', 'google', 'models', 'mcp.Bad name'].map((id) => `mcp offers ${id}, which is not mcp.<name>`),
    ...['mcp offers mcp.maker as a maker of models', 'mcp offers mcp.wiki twice'],
  ]);
  // Without a name of its own it is not even begun.
  await assert.rejects(x.add('mcp.maker'), missing);
});

test('registry.built_in: two services with the same id stop the start', async (t) => {
  const f = fakeStart(t);
  await f.start([
    fakeModule('some', {
      wire() {
        registerConnection(bare);
        assert.throws(() => registerConnection({ ...bare, name: 'Another' }));
        assert.throws(() => registerConnection({ ...bare, id: 'mcp.plain' }));
      },
    }),
  ]);
});

test('registry.extra: a descriptor cannot replace what the sign-in itself says in the address', async (t) => {
  const f = fakeStart(t);
  const extra = { ...{ scope: 'everything', state: 'x', prompt: 'consent' }, code_challenge_method: 'plain' };
  const q = { endpoints: { authorize: 'https://a.example/', token: 'https://a.example/t' }, extra };
  const oauth = { signIn: 'oauth', redirect: 'loopback' } as const;
  await f.start([
    fakeModule('some', {
      wire() {
        const granted = (): Promise<'yes'> => Promise.resolve('yes');
        const other = { ...q, scopeParam: 'user_scope', extra: { user_scope: 'everything' } };
        registerConnection({ ...bare, ...oauth, granted, oauth: () => q });
        registerConnection({ ...bare, ...oauth, id: 'by_other_name', granted, oauth: () => other });
      },
    }),
  ]);
  assert.deepEqual(faultsOf().faults, [
    'plain takes over scope, state, code_challenge_method in the address of the consent',
    'by_other_name takes over user_scope in the address of the consent',
  ]);
  const c = { id: 'program', endpoints: q.endpoints };
  const o = { redirect: 'http://127.0.0.1:49391', state: 'ours', verifier: 'v' };
  const said = (scopes: string[]): Record<string, string> =>
    Object.fromEntries(new URL(consentAddress(c, { ...q, scopes }, o)).searchParams);
  const { scope, state, prompt, code_challenge_method: method } = said(['read']);
  assert.deepEqual([scope, state, prompt, method], ['read', 'ours', 'consent', 'S256']);
  // Also when nothing is asked for.
  assert.equal(said([])['scope'], undefined);
});

test('registry.orphan_part: a part without its suite, and a suite without a part, stop the start', async (t) => {
  for (const wrong of [
    () => registerConnection({ ...bare, id: 'part', suite: 'nobody' }),
    () => registerSuite(googleSuite(() => () => Promise.reject(new Error('nothing is asked here')))),
  ]) {
    const f = fakeStart(t);
    await f.start([fakeModule('some', { wire: wrong })]);
    assert.throws(refuseOrphans, over);
  }
});

test('guard.restore: no real account is let in until the backup is proven, and a key of a maker always is', async (t) => {
  const x = await connectionsStart(t, { isTest: false });
  assert.deepEqual(guardNames(), ['restore']);
  await assert.rejects(x.add('google'), refused('restore_not_proven'));
  assert.deepEqual((await x.list()).accounts, []);
  assert.deepEqual(
    x.read((r) => x.port('connections').setupRow(r)),
    { name: 'accounts', state: 'later', reason: 'restore_not_proven' },
  );
  x.keys.keys.set('m', sam);
  const maker = await x.add('maker');
  await x.enter(maker.id, { key: 'm' });
  assert.equal((await x.check(maker.id)).status, 'connected');
  // The module that the daemon of a release starts with has nothing to connect yet, and starts.
  assert.equal(connectionsModule({ isTest: false }).name, 'connections');
});

test('open_service: it holds no account of the owner, so it is let in before the backup and counts as none', async (t) => {
  const x = await connectionsStart(t, {
    isTest: false,
    more: () => openDescriptors().forEach((d) => registerConnection(d)),
  });
  const services = x.port('openServices');
  assert.equal(
    x.read((r) => services.state(r, 'weather')),
    'new',
  );
  x.tx((tx) => services.turnOn(tx, 'weather', 'dev_1'));
  assert.equal(
    x.read((r) => services.state(r, 'weather')),
    'on',
  );
  // The same by the page, where the owner turns it on without a question of a bot.
  const places = await x.add('places');
  assert.equal((await x.check(places.id)).status, 'connected');
  assert.equal(
    x.read((r) => services.state(r, 'places')),
    'on',
  );
  assert.deepEqual((await x.list()).accounts.map((a) => a.service).sort(), ['places', 'weather']);
  assert.deepEqual(
    x.read((r) => x.port('connections').setupRow(r)),
    { name: 'accounts', state: 'later', reason: 'restore_not_proven' },
  );
  assert.equal(x.web.asked.length, 0, 'to switch it on asks nobody');

  await x.route('POST /accounts/{id}/pause', { params: { id: places.id } });
  assert.equal(
    x.read((r) => services.state(r, 'places')),
    'off',
  );
  assert.throws(() => x.tx((tx) => services.turnOn(tx, 'places')), codeIs('paused'), 'only the owner does');
  await x.resume(places.id);
  assert.equal(
    x.read((r) => services.state(r, 'places')),
    'on',
  );
});

test('guard.restore: it is asked again before a new identity is taken in, and not for a sign-in again', async (t) => {
  const x = await connectionsStart(t, {
    guard: (_, d) => (d.group === 'models' ? null : x.guard.reason),
  });
  const v = await x.connect('google', x.auth.google, sam);
  const late = await x.add('google', { space: 'work' });
  const { url } = await x.open(late.id);
  x.guard.reason = 'drill_overdue';
  await assert.rejects(
    x.finish(late.id, x.auth.google.consent(url, { as: samAtWork })),
    refused('drill_overdue'),
  );
  assert.equal((await x.view(late.id)).words, 'not_finished');
  assert.equal((await x.signIn(v.id, x.auth.google, sam)).status, 'connected');
});

test('setup.row: next, later with its reason, and done', async (t) => {
  const x = await connectionsStart(t);
  const row = () => x.read((r) => x.port('connections').setupRow(r));
  assert.deepEqual(row(), { name: 'accounts', state: 'next' });
  x.guard.reason = 'restore_not_proven';
  assert.deepEqual(row(), { name: 'accounts', state: 'later', reason: 'restore_not_proven' });
  x.guard.reason = null;
  const v = await x.connect('google', x.auth.google, sam);
  assert.deepEqual(row(), { name: 'accounts', state: 'done' });
  await x.route('POST /accounts/{id}/pause', { params: { id: v.id } });
  assert.deepEqual(row(), { name: 'accounts', state: 'done' });
});

test('key.entries: three entries are one connection, and only the bundle holds the secret one', async (t) => {
  const x = await connectionsStart(t);
  const service = (await x.list()).services.find((s) => s.id === 'imap');
  assert.deepEqual(
    service?.entries?.map((e) => [e.name, e.secret, e.default]),
    [
      ['address', false, undefined],
      ['password', true, undefined],
      ['server', false, 'imap.example.com'],
    ],
  );
  x.keys.keys.set('app-password-1', sam);
  const { id, next } = await x.add('imap');
  assert.equal(next, 'key');
  await x.enter(id, { address: sam.email, password: 'app-password-1', server: 'imap.example.com' });
  assert.equal((await x.check(id)).status, 'connected');
  assert.deepEqual([(await x.view(id)).label, (await x.view(id)).words], [sam.email, 'working']);
  assert.ok(!x.written().includes('app-password-1'));
  assert.ok(JSON.stringify([...x.keychain.secrets.values()]).includes('app-password-1'));
  await assert.rejects(x.enter(id, { something: 'x' }));
});

test('spaces: a bot of another space neither sees nor uses an account', async (t) => {
  const x = await connectionsStart(t);
  const v = await x.connect('google', x.auth.google, sam);
  const c = x.port('connections');
  const mail = v.parts?.[0]?.id ?? '';
  assert.deepEqual(
    x.read((r) => c.known(r, 'personal')).map((a) => a.service),
    ['google_mail', 'google_calendar', 'google_files'],
  );
  assert.deepEqual(
    x.read((r) => c.known(r, 'work')),
    [],
  );
  assert.ok((await c.use(mail, 'personal', (y) => y.token())).startsWith('access-'));
  for (const id of [mail, v.id])
    await assert.rejects(
      c.use(id, 'work', (y) => y.token()),
      missing,
    );
  // What a tool may show has no secret, no address of a server and no way in.
  assert.deepEqual(Object.keys(x.read((r) => c.known(r, 'personal'))[0] ?? {}).sort(), [
    ...['id', 'label', 'service', 'space', 'state'],
  ]);
});

test('no_model_admin: no tool makes, signs in, pauses, resumes or removes a connection', async (t) => {
  await connectionsStart(t);
  // The tool of rule 57 reads and offers. An operation more would be a way around the owner's tap.
  for (const { name, operations } of new Tools().all())
    if (name === 'connections') assert.deepEqual(Object.keys(operations).sort(), ['offer', 'state']);
    else assert.doesNotMatch(name, /connect|account|sign_in|oauth/);
});
