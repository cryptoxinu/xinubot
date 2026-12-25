import assert from 'node:assert/strict';
import { test } from 'node:test';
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
