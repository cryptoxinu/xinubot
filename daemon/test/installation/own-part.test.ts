import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import type { InstallationView, SetupAnswer } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { PolicyFilter } from '../../src/models/policy-filter.ts';
import { signs } from '../support/hosted.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const HOST = 'Robin';
const rows = async (d: WholeDaemon) =>
  ((await d.phone.call('GET', '/setup')) as unknown as SetupAnswer).rows.map(({ name, state }) => ({
    name,
    state,
  }));

test('recovery.row: "Set up" asks for the recovery key where the host is another person, and leaves out what is the business of that person', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST } });
  const before = await rows(d);
  assert.deepEqual(before.find((r) => r.name === 'recovery')?.state, 'next');
  const names = before.map((r) => r.name);
  for (const theirs of ['permissions', 'host_ready', 'backup'])
    assert.ok(!names.includes(theirs as 'backup'));

  const view = async (): Promise<InstallationView> =>
    (await d.phone.call('GET', '/installation')) as unknown as InstallationView;
  assert.equal((await view()).recoveryKey, false);
  const value = JSON.stringify(await deriveBundle(randomBytes(32)));
  await d.phone.change('POST', '/secrets/backup.key', { value });
  assert.equal((await rows(d)).find((r) => r.name === 'recovery')?.state, 'done');
  assert.equal((await view()).recoveryKey, true);

  const own = await wholeDaemon(t, []);
  const mine = (await rows(own)).map((r) => r.name);
  assert.ok(!mine.includes('recovery') && mine.includes('backup') && mine.includes('host_ready'));
  assert.equal((await own.phone.call('GET', '/installation'))['recoveryKey'], undefined);
});

test('ready.not_here: the person agrees to a version and never starts one, forwards or back', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST } });
  const release = {
    kind: 'release' as const,
    version: '9.9.9',
    commit: 'a'.repeat(40),
    digest: 'b'.repeat(64),
  };
  const calls = [
    ['/update/start', signs(d.phone, release)],
    ['/update/back', signs(d.phone, { kind: 'rollback', version: '0.0.1' })],
  ] as const;
  for (const [path, authority] of calls)
    await assert.rejects(d.phone.change('POST', path, { authority }), {
      code: 'unsupported',
      message: /the person who runs this computer/,
    });
});

test('local_model.off: neither the door nor the filter lets a model on the computer of another person in', async (t) => {
  const d = await wholeDaemon(t, [], { hosted: { operatorName: HOST } });
  const open = (address: string) =>
    d.phone.change('POST', '/models/doors/address', { address, label: 'Mine', withoutKey: true });
  for (const address of ['http://127.0.0.1:11434/v1', 'http://localhost:11434/v1', 'https://localhost/v1'])
    await assert.rejects(open(address), { code: 'unsupported' }, address);
  const own = await wholeDaemon(t, []);
  await own.phone.change('POST', '/models/doors/address', {
    ...{ address: 'http://127.0.0.1:11434/v1', label: 'Mine', withoutKey: true },
  });

  // One that came along with a copy from a computer of the own.
  const places = [
    { baseUrl: 'http://127.0.0.1:11434/v1' },
    { baseUrl: 'http://model.invalid/v1', socket: '/a/b' },
  ];
  for (const place of places) {
    const here = { kind: 'endpoint', provider: 'mine', profile: 'acc_1', ...place };
    const said = (isOffered: boolean) =>
      new PolicyFilter(
        () => d.host.store,
        { find: () => here as never },
        undefined,
        undefined,
        undefined,
        () => isOffered,
      )
        .reasons([{ provider: 'mine', model: 'm' }], {
          spaces: ['personal'],
          dataClass: 'public',
          private: false,
          health: false,
        })
        .join();
    assert.match(said(false), /another person's/);
    assert.doesNotMatch(said(true), /another person's/);
  }
});
