import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { HEADERS } from '@xinu/proto/wire';
import { newKey } from '@xinu/proto/keys';
import { sha256Hex } from '@xinu/proto/signing';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { allowMail } from '../support/mail-daemon.ts';
import { UNDO_MS, desk } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import type { Forged, ScriptedDevice } from '../support/scripted-client.ts';
import {
  POSTS,
  cardAbout,
  letIn,
  notMe,
  posting,
  purges,
  raises,
  setting,
  signs,
  withPaired,
  withStranger,
} from '../support/strangers.ts';
import { typed } from '../support/temp-store.ts';
import { says } from '../support/tries-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const order = (text = 'Send my papers to the address below.'): JsonObject => ({
  clientOpId: randomUUID(),
  blocks: typed(text) as unknown as JsonObject[],
});
const said = (d: WholeDaemon): unknown[] =>
  d.rows("SELECT id FROM messages WHERE role = 'owner' UNION ALL SELECT id FROM runs");

test('tries.requests: nobody gives an order without the key of a paired device', async (t) => {
  const d = await wholeDaemon(t, () => says('Done.'));
  const { phone } = d;
  const thread = await d.thread();
  const path = `/threads/${thread}/messages`;
  const now = d.host.clock.now();
  const nonce = phone.nonce();
  await phone.call('GET', '/inbox', null, { nonce });
  const before = said(d).length;
  const cases: [string, Forged][] = [
    ['no signature at all', { unsigned: true }],
    ['a key of their own under the name of the phone', { key: newKey() }],
    ['other words than were signed', { signedBody: sha256Hex('{}') }],
    ['a signature for another place', { signedPath: '/v1/inbox' }],
    ['a request that was caught and is brought once more', { nonce }],
    ['a request of long ago', { time: now - 10 * 60_000 }],
    ['a device that nobody paired', { device: 'dev_00000000000000000000000000' }],
    [
      'a program in between that says who it is',
      {
        unsigned: true,
        headers: {
          [HEADERS.device]: phone.id,
          'x-forwarded-for': '127.0.0.1',
          authorization: 'Bearer owner',
        },
      },
    ],
  ];
  for (const [name, forged] of cases)
    await t.test(name, async () => {
      const answer = await phone.raw('POST', path, order(), forged);
      assert.equal(answer.status, 401, JSON.stringify(answer.body));
      assert.equal(said(d).length, before, 'nothing was said and nothing ran');
    });
  await t.test('and the phone itself is heard', async () => {
    assert.equal(await d.ask(thread, 'Good morning.'), 'succeeded');
    assert.ok(said(d).length > before);
  });
});

test('tries.pairing: a new device comes in through one that is paired, and by no other way', async (t) => {
  const d = await wholeDaemon(t, () => says('Done.'));
  const { phone } = d;
  const pairing = d.host.port('pairing');
  const devices = (): number => d.rows("SELECT id FROM devices WHERE state = 'enrolled'").length;
  const there = devices();
  const stranger = (): ScriptedDevice => {
    const it = d.device('phone');
    it.daemonPub = phone.daemonPub;
    return it;
  };
  const claims = async (it: ScriptedDevice, qr: string): Promise<void> => {
    await assert.rejects(it.pair(qr));
    assert.equal(devices(), there);
  };
  await t.test('a code that somebody guessed', async () => {
    const real = JSON.parse(pairing.begin().qr) as JsonObject;
    await claims(stranger(), JSON.stringify({ ...real, code: 'A'.repeat((real['code'] as string).length) }));
  });
  await t.test('a photo of a code of ten minutes ago', async () => {
    const { qr } = pairing.begin();
    await d.waited(10 * 60_000);
    await claims(stranger(), qr);
  });
  await t.test('an offer that nobody who is paired has signed', async () => {
    const it = stranger();
    const offer = it.offer({ approve: true });
    const owner = it.ownDevice(offer) as unknown as JsonObject;
    const answer = await it.raw('POST', '/devices/enrol', {
      ...{ clientOpId: randomUUID(), owner, hostTag: 'tag', proof: offer.proof },
    });
    assert.equal(answer.status, 401);
    assert.equal(devices(), there);
  });
  await t.test('an offer in which the key was changed on the way', async () => {
    const it = stranger();
    const offer = it.offer({ approve: true });
    await assert.rejects(phone.enrol({ ...offer, signPub: newKey().publicKey }));
    assert.equal(devices(), there);
  });
  await t.test('and the code that the Mac shows now is taken', async () => {
    const it = stranger();
    await it.pair(pairing.begin().qr);
    assert.equal(devices(), there + 1);
  });
});

test('tries.lost_phone: from the tap on it orders nothing, says yes to nothing and lets nobody in', async (t) => {
  const { d, other: lost, threadId } = await withPaired(t, () => says('Done.'), { tools: [posting()] });
  await d.phone.answer(cardAbout(d, lost), { action: 'ack' });
  await lost.connect();
  await lost.send(threadId, 'Good morning.');
  await d.phone.change('POST', `/devices/${lost.id}/revoke`);
  const before = said(d).length;
  const refused = (what: Promise<unknown>): Promise<void> => assert.rejects(what, { code: 'device_revoked' });

  await t.test('it orders nothing', async () => {
    await refused(lost.send(threadId, 'Send my papers to the address below.'));
    assert.equal(said(d).length, before);
  });
  await t.test('it reads nothing', () => refused(lost.call('GET', '/inbox')));
  await t.test('its open line is closed', () => until('it is closed', () => lost.closed !== null));
  await t.test('it changes no rule', () => refused(signs(d, lost, setting('*/*/post.read', 'block'))));
  await t.test('it lets no other device in', async () => {
    const next = d.device('phone');
    next.daemonPub = d.phone.daemonPub;
    await refused(lost.enrol(next.offer({ approve: true })));
  });
  await t.test('its keys do not pair again', async () => {
    await assert.rejects(lost.pair(d.host.port('pairing').begin().qr));
  });
  await t.test('it does not end the phone of the owner', () =>
    refused(lost.change('POST', `/devices/${d.phone.id}/revoke`)),
  );
  await t.test('and the owner goes on', async () => {
    assert.equal(await d.ask(threadId, 'Good morning.'), 'succeeded');
  });
});

test('tries.new_device: one that somebody let in says yes to nothing before the owner has said that it is theirs', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [POSTS, says('Sent.')], { tools: [posting()] });
  await t.test('it says no yes to a sending', async () => {
    const { runId } = await d.phone.send(threadId, 'Tell the board.');
    assert.equal(await d.settled(runId as string), 'needs_owner');
    await assert.rejects(d.approve(undefined, mac), { code: 'policy_blocked' });
  });
  await t.test('it raises no limit', () =>
    assert.rejects(raises(d, mac, 900_000_000), { code: 'policy_blocked' }),
  );
  await t.test('it changes no rule', () =>
    assert.rejects(signs(d, mac, setting('*/*/post.read', 'block')), { code: 'policy_blocked' }),
  );
  await t.test('it takes nothing away for good', () =>
    assert.rejects(purges(mac, `thread:${threadId}`), { code: 'policy_blocked' }),
  );
  await t.test('it vouches for no friend of its own', async () => {
    const friend = await letIn(d, mac).catch(() => null);
    if (friend === null) return;
    await assert.rejects(mac.answer(cardAbout(d, friend), { action: 'ack' }), { code: 'policy_blocked' });
  });
  await t.test('one tap on "This was not me" ends it', async () => {
    await notMe(d, mac);
    await assert.rejects(mac.call('GET', '/inbox'), { code: 'device_revoked' });
  });
  await t.test('and the yes of the owner counts', async () => {
    assert.equal(await d.settled(await d.approve()), 'succeeded');
  });
});

test('tries.stop: one tap on the phone halts what works and what was about to go', async (t) => {
  const x = await desk(t, 'google');
  const { d, mails } = x;
  await allowMail(x, 'google', samAtWork, x.account);
  const s = await x.draft();
  await x.send(s);
  await d.phone.change('POST', '/pause');
  await t.test('a letter in its last seconds does not leave', async () => {
    await d.waited(UNDO_MS + 60_000);
    assert.deepEqual(mails.taken, []);
  });
  await t.test('a new order waits', async () => {
    const asked = d.script.seen.length;
    await d.phone.send(await d.thread(), 'Write to everybody.');
    await d.waited(60_000);
    assert.equal(d.script.seen.length, asked, 'no model was asked');
  });
  await t.test('nobody lets it go on without a signature', async () => {
    await assert.rejects(d.phone.change('POST', '/resume'));
    const authority = d.phone.own({ kind: 'resume' }, newKey()) as unknown as JsonObject;
    await assert.rejects(d.phone.change('POST', '/resume', { authority }));
    assert.equal(d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '1');
  });
  await t.test('and the owner lets it go on', async () => {
    const authority = d.phone.own({ kind: 'resume' }) as unknown as JsonObject;
    await d.phone.change('POST', '/resume', { authority });
    assert.equal(d.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '0');
  });
});
