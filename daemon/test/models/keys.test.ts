import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../support/model-lab.ts';
import { itIsMine, withStranger } from '../support/strangers.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const NAME = 'provider.fake';

test('keys.replaced: a key that the vendor refuses, or that cannot be tried, leaves the good one where it is', async (t) => {
  const d = await wholeDaemon(t, []);
  const good = d.mac.secrets.get(NAME);
  const row = (): unknown => d.rows("SELECT state, rev, binding FROM accounts WHERE kind = 'provider'")[0];
  const before = row();
  const { catalogue } = d.server;
  const paste = (value: string) => d.phone.change('POST', `/secrets/${NAME}`, { value });

  d.server.catalogue = 401;
  await assert.rejects(paste('half-a-key'), { code: 'provider_auth' });
  d.server.catalogue = 500;
  await assert.rejects(paste('a-key-nobody-tried'), { code: 'provider_error' });
  assert.equal(d.mac.secrets.get(NAME), good);
  assert.deepEqual(row(), before);
  assert.ok(!d.lines.join('').includes('half-a-key'));

  d.server.catalogue = catalogue;
  await paste('another-good-key');
  assert.equal(d.mac.secrets.get(NAME), 'another-good-key');
  assert.notDeepEqual(row(), before);
});

test('keys.bundle: a key that comes as an entry of a bundle is refused, and the good one stays', async (t) => {
  const d = await wholeDaemon(t, []);
  const good = d.mac.secrets.get(NAME);
  const row = (): unknown => d.rows("SELECT state, rev, binding FROM accounts WHERE kind = 'provider'")[0];
  const before = row();
  await assert.rejects(
    d.phone.change('POST', `/secrets/${NAME}`, { value: 'another-good-key', entry: 'key' }),
    { code: 'invalid_argument' },
  );
  assert.equal(d.mac.secrets.get(NAME), good);
  assert.deepEqual(row(), before);
});

test('keys.first: the first key of a vendor is kept, though the list of its models cannot be read', async (t) => {
  const d = await wholeDaemon(t, []);
  d.store.tx((tx) => tx.prepare("UPDATE accounts SET state = 'removing' WHERE kind = 'provider'").run([]));
  d.server.catalogue = 500;
  await d.phone.change('POST', `/secrets/${NAME}`, { value: 'shown-only-once' });
  assert.equal(d.mac.secrets.get(NAME), 'shown-only-once');
});

test('keys.why: the list of models says whether the key was refused or the vendor could not be asked', async (t) => {
  const d = await wholeDaemon(t, []);
  const ask = () => d.phone.call('GET', '/models?provider=fake&spaces=personal');
  d.server.catalogue = 401;
  await assert.rejects(ask(), { code: 'provider_auth' });
  d.server.catalogue = 500;
  await assert.rejects(ask(), { code: 'provider_error' });
});

test('keys.waits: a key from a device that the owner is still asked about makes its sign-in with their yes', async (t) => {
  const { d, mac } = await withStranger(t, []);
  const name = 'provider.anthropic';
  const signIns = () =>
    d.rows("SELECT id FROM accounts WHERE json_extract(config, '$.provider.keyName') = ?", name).length;
  assert.deepEqual(await mac.change('POST', `/secrets/${name}`, { value: 'given-too-early' }), {
    waits: true,
  });
  assert.equal(signIns(), 0);
  await itIsMine(d, mac);
  assert.equal(signIns(), 1);
  await until('Xinu Host has released it', () => d.mac.secrets.get(name) === 'given-too-early');
});
