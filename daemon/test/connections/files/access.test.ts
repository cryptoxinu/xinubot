import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionView } from '@xinu/proto';
import { until } from '../../support/model-lab.ts';
import { googleNo } from '../../support/fake-cloud.ts';
import { DRIVE, GRAPH, filesLab } from '../../support/files-lab.ts';
import { sam } from '../../support/fake-auth/profiles.ts';
import { codeIs } from '../../support/temp-store.ts';

test('files.access: a public link, a shared drive and a refused answer are never the owner alone', async (t) => {
  const x = await filesLab(t);
  for (const suite of ['google', 'microsoft'] as const) {
    const service = x[suite];
    const mine = service.add({ id: 'mine', name: 'Mine' });
    service.add({ id: 'link', name: 'Link', others: [{ role: 'reader', kind: 'link' }] });
    service.add({ id: 'group', name: 'Group', others: [{ role: 'writer', kind: 'group' }] });
    const a = await x.joined(suite);
    assert.equal(await x.cloud.access(a, 'mine'), 'only_owner');
    assert.equal(await x.cloud.access(a, 'link'), 'shared');
    assert.equal(await x.cloud.access(a, 'group'), 'shared');
    // It is asked again each time.
    mine.others.push({ role: 'reader', kind: 'link' });
    assert.equal(await x.cloud.access(a, 'mine'), 'shared');
    mine.others.pop();

    assert.equal(await x.cloud.access(a, 'nowhere'), 'unknown');
    service.instead = () => ({
      status: 403,
      type: 'application/json',
      body: '{"error":{"code":"accessDenied"}}',
    });
    assert.equal(await x.cloud.access(a, 'mine'), 'unknown');
    service.instead = () => ({ body: 'nothing that can be read' });
    assert.equal(await x.cloud.access(a, 'mine'), 'unknown');
    service.instead = () => null;
    assert.equal((await x.view(a.root)).words, 'working', 'a no to one file is none to the account');
  }
  x.google.add({ id: 'team', name: 'Team', drive: 'drive-1' });
  const { accounts } = await x.list();
  const google = accounts.find((v) => v.service === 'google');
  const team = { id: google?.parts?.[0]?.id ?? '', space: 'personal' };
  assert.equal(await x.cloud.access(team, 'team'), 'shared');
});

test('files.ended: a sign-in that ended asks the owner once, whoever noticed it', async (t) => {
  const x = await filesLab(t);
  x.thread();
  x.google.add({ id: 'mine', name: 'Mine' });
  const a = await x.joined('google');
  x.auth.google.end(sam);
  const three = [
    x.cloud.search(a, { words: ['mine'] }, 5),
    x.cloud.meta(a, 'mine'),
    x.cloud.access(a, 'mine'),
  ];
  const met = await Promise.allSettled(three);
  for (const m of met) assert.ok(m.status === 'rejected' && codeIs('needs_sign_in')(m.reason));
  const is = async (): Promise<ConnectionView> => x.view(a.root);
  await until('the owner is asked', () => x.row(a.root)['state'] === 'needs_sign_in');
  assert.equal((await is()).reason, 'expired');
  const cards = x.read((r) =>
    r.prepare("SELECT id FROM cards WHERE kind = 'sign_in' AND state = 'open'").all(),
  );
  assert.equal(cards.length, 1);
  x.since(DRIVE);
  await assert.rejects(x.cloud.meta(a, 'mine'), codeIs('needs_sign_in'));
  assert.deepEqual(x.since(DRIVE), [], 'nothing goes out without a sign-in');

  await x.signIn(a.root, x.auth.google, sam);
  assert.equal((await x.cloud.meta(a, 'mine')).name, 'Mine');
  assert.equal((await is()).words, 'working');
});

test('files.part: Drive that is not switched on stops the part and not the suite, and a service that is away stops nothing', async (t) => {
  const x = await filesLab(t);
  x.google.add({ id: 'mine', name: 'Mine' });
  const a = await x.joined('google');
  x.google.instead = () => googleNo('accessNotConfigured');
  await assert.rejects(x.cloud.meta(a, 'mine'));
  const v = await x.view(a.root);
  assert.deepEqual([v.words, v.parts?.[0]?.reason], ['working', 'more_access_needed']);

  const m = await x.joined('microsoft');
  x.microsoft.instead = () => ({ status: 503 });
  await assert.rejects(x.cloud.meta(m, 'mine'), codeIs('timeout'));
  assert.equal((await x.view(m.root)).words, 'working');
  // It is looked at again until it is back, and then left alone.
  x.microsoft.instead = () => null;
  x.since(GRAPH);
  await x.clock.advance(60_000);
  await until('it is asked again', () => x.web.asked.some((r) => r.path.includes('/root/children?')));
  await x.clock.advance(0);
  x.since(GRAPH);
  await x.clock.advance(60 * 60_000);
  assert.deepEqual(x.since(GRAPH), []);
});

test('files.idle: a day with nobody asking makes no request to a drive', async (t) => {
  const x = await filesLab(t);
  await x.joined('google');
  await x.joined('microsoft');
  await x.clock.advance(1_000);
  x.since(DRIVE);
  x.since(GRAPH);
  const renewed = x.auth.google.count.renewals;
  for (let hour = 0; hour < 24; hour += 1) {
    await x.clock.advance(60 * 60_000);
    await x.job('connections.renew');
    await x.job('connections.health');
  }
  assert.deepEqual([x.since(DRIVE), x.since(GRAPH)], [[], []]);
  assert.ok(x.auth.google.count.renewals > renewed, 'the sign-ins went on');
  assert.ok((await x.list()).accounts.every((v) => v.words === 'working'));
});
