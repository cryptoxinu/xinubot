import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SetupAnswer } from '@xinu/proto';
import { until } from '../support/engine-start.ts';
import { SECOND } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const NAME = 'provider.anthropic';
const signIns = (d: WholeDaemon, name = NAME) =>
  d
    .rows(
      `SELECT id, label, state, binding, json_extract(config, '$.provider.slug') AS slug FROM accounts
       WHERE kind = 'provider' AND json_extract(config, '$.provider.keyName') = ?`,
      name,
    )
    .map((r) => ({ ...r }));
/** As the window of Xinu Host does it: the value goes into the Keychain, and the name to the daemon. */
const type = async (d: WholeDaemon, name: string, value: string): Promise<void> => {
  d.mac.secrets.set(name, value);
  await d.mac.call('daemon.secret_typed', { name });
};

test('typed_keys.new: a key that is typed at the Mac makes one sign-in, and the next one takes its place there', async (t) => {
  const d = await wholeDaemon(t, []);
  await type(d, NAME, 'typed-at-the-mac');
  await until('the sign-in is there', () => signIns(d).length === 1);
  const [{ id, ...said } = assert.fail()] = signIns(d);
  assert.ok(id);
  assert.deepEqual(said, { label: 'Claude key', state: 'ok', binding: 1, slug: 'anthropic' });
  await type(d, NAME, 'typed-once-more');
  await until('the new key counts', () => signIns(d)[0]?.['binding'] === 2);
  assert.equal(signIns(d).length, 1);
  assert.doesNotMatch(d.lines.join(''), /typed-at-the-mac|typed-once-more/);
  const noted = d
    .rows("SELECT body FROM audit_log WHERE kind = 'secret' ORDER BY n")
    .map((r) => JSON.parse(String(r['body'])) as unknown);
  assert.deepEqual(noted, Array(2).fill({ name: NAME, deviceId: 'host' }));
});

test('typed_keys.beside: it gets a name of its own beside a sign-in of that name at another address', async (t) => {
  const its = { ...SECOND, slug: 'anthropic', wire: 'anthropic' as const, label: 'A gateway' };
  const d = await wholeDaemon(t, [], { signIns: [its] });
  await type(d, NAME, 'typed-at-the-mac');
  await until('the sign-in is there', () => signIns(d).length === 1);
  assert.equal(signIns(d)[0]?.['slug'], 'anthropic-2');
  const id = String(signIns(d)[0]?.['id']);
  assert.ok(!('fault' in (d.host.port('modelFacts').signIn(id) ?? assert.fail())));
});

test('typed_keys.found: one that was typed while no daemon ran is found at the start', async (t) => {
  const d = await wholeDaemon(t, [], { secrets: { 'provider.openai': 'typed-before-the-start' } });
  await until('the sign-in is there', () => signIns(d, 'provider.openai').length === 1);
  assert.deepEqual([signIns(d, NAME), signIns(d, 'provider.google')], [[], []]);
});

test('typed_keys.set_up: it opens no space, and "Set up" names it as the next step', async (t) => {
  const d = await wholeDaemon(t, []);
  // As it is before the owner has allowed any model anywhere.
  d.store.tx((tx) => {
    tx.prepare("DELETE FROM accounts WHERE kind = 'provider'").run([]);
    tx.prepare("DELETE FROM policy_items WHERE kind = 'provider_entry'").run([]);
  });
  const row = async () => {
    const { rows } = (await d.phone.call('GET', '/setup')) as unknown as SetupAnswer;
    return rows.find((r) => r.name === 'model_key');
  };
  assert.equal((await row())?.reason, 'Sign in to a model: with a plan, or with a key.');
  await type(d, NAME, 'typed-at-the-mac');
  await until('the sign-in is there', () => signIns(d).length === 1);
  assert.deepEqual(await row(), {
    ...{ name: 'model_key', state: 'next' },
    reason: '“Claude key” is on your Mac. Allow it among the sign-ins.',
  });
  const work = { spaces: ['personal'], dataClass: 'public' as const, private: false };
  const its = { provider: 'anthropic', model: 'any' };
  assert.deepEqual(d.host.port('allowedChain')([its], work), []);
});

test('typed_keys.labels: Xinu Host is told what each key is for, also one that two sign-ins share, and never a value', async (t) => {
  const its = { ...SECOND, slug: 'gateway', label: 'My gateway' };
  const d = await wholeDaemon(t, [], { signIns: [its] });
  await type(d, NAME, 'typed-at-the-mac');
  await until('the sign-in is there', () => signIns(d).length === 1);
  const labels = async () => {
    const answer = await d.mac.call('daemon.secret_labels', {});
    assert.doesNotMatch(JSON.stringify(answer), /typed-at-the-mac/);
    return new Map(answer.items.map((x) => [x.name, x.label]));
  };
  const first = await labels();
  assert.equal(first.get(NAME), 'Claude key');
  assert.ok(
    [...first].some(([name, label]) => name.startsWith('provider.gateway') && label === 'My gateway'),
  );
  const idOf = (letter: string): string => `acc_${letter.repeat(26)}`;
  const add = (id: string, kind: string, state: string, label: string, config: object) =>
    d.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
           VALUES (?, 'personal', ?, ?, ?, 0, 1, 1, 1, ?, 0)`,
        )
        .run([id, kind, label, state, JSON.stringify(config)]),
    );
  const provider = { slug: 'anthropic-9', wire: 'anthropic', auth: 'api_key', keyName: NAME };
  add(idOf('2'), 'provider', 'ok', 'Second', { provider });
  add(idOf('3'), 'site', 'ok', 'Library', {});
  add(idOf('4'), 'site', 'removing', 'Old library', {});
  const then = await labels();
  assert.deepEqual(then.get(NAME)?.split(' and ').sort(), ['Claude key', 'Second']);
  assert.equal(then.get(`site.${idOf('3')}`), 'Library');
  assert.ok(!then.has(`site.${idOf('4')}`));
});
