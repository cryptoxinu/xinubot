import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { signNotice } from '../support/hosted.ts';
import { newMac } from '../support/new-mac.ts';
import { readRestore, says, usedDaemon } from '../support/used-daemon.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { latePush, wrongDaemon } from './support/cases.ts';
import { OPERATOR, twoInstallations } from './support/installation.ts';

test('ST-161, ST-167: a phone that comes to the wrong one leaves nothing there, and a late push opens nowhere', async (t) => {
  const pair = await twoInstallations(t, { hosted: true });
  await t.test('wrong daemon: at its own address, and at the one that was the other’s', async () => {
    assert.deepEqual(await wrongDaemon(pair), []);
  });
  await t.test('late push: a phone that has gone to the other one', async () => {
    assert.deepEqual(await latePush(pair), []);
  });
});

test('ST-162, ST-170: a backup that is put back on the computer of another person waits for the notice, and then for its owner', async (t) => {
  const { d: old, key, disk, set, thread } = await usedDaemon(t);
  const mac = newMac(t, { disk, key, set });
  const d = await wholeDaemon(t, [says('The word was marzipan.')], {
    ...{ hosted: { operatorName: OPERATOR }, backup: { root: disk, key: JSON.stringify(key) } },
    again: { root: mac.root, secrets: mac.secrets },
  });
  assert.notEqual(
    d.host.port('identity').publicKey(),
    old.phone.daemonPub,
    'it is an installation of its own',
  );
  d.phone.sign = old.phone.sign;
  const { id: deviceId, epoch } = old.phone;
  await d.phone.pair(d.host.port('pairing').begin().qr, { rePair: { deviceId, epoch } });

  const pending = async (): Promise<unknown> => (await d.phone.call('GET', '/installation'))['notice'];
  assert.equal(await pending(), 'pending');
  for (const [method, path] of [
    ['GET', '/snapshot'],
    ['GET', '/restore'],
    ['POST', '/sync/ledger'],
    ['POST', '/resume'],
  ] as const) {
    const said = await d.phone.raw(method, path, method === 'GET' ? null : {});
    assert.equal(said.body['code'], 'notice_pending', path);
  }
  assert.equal(d.script.seen.length, 0);

  await signNotice(d.phone, OPERATOR);
  await assert.rejects(
    pending(),
    { code: 'conflict' },
    'from here on what the phone still knows comes first',
  );
  await d.phone.call('POST', '/sync/ledger', { entries: [] });
  assert.equal(await pending(), 'signed');
  const s = await d.phone.snapshot();
  assert.ok(s.threads.some((x) => x.id === thread));
  assert.equal(s.paused, true, 'the notice is no leave to begin');
  assert.equal(d.script.seen.length, 0);
  assert.equal((await readRestore(d.phone)).kind, 'restore');
  const authority = d.phone.own({ kind: 'resume' }) as unknown as JsonObject;
  assert.deepEqual(await d.phone.change('POST', '/resume', { authority }), { paused: false });
});
