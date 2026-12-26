import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, LinkView } from '@xinu/proto';
import { linkKeyOf, linkSecretOfCode } from '@xinu/proto/keys';
import { systemClock } from '../../src/clock.ts';
import { TOO_LONG } from '../../src/gateway/link.ts';
import { HOST_LINK, LinkWay, newLinkKey } from '../support/link-way.ts';
import { freePort, program } from '../support/program.ts';
import { Refused, ScriptedClients, type ScriptedDevice, until } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const keyOfCode = (code: string): string => linkKeyOf(linkSecretOfCode(Buffer.from(code, 'base64url')));

/** Clients whose way can be changed, as a phone goes over from the key of the code to its own. */
const clientsOver = (t: TestContext, at: { port: number }) =>
  new ScriptedClients(t, {
    ...{ clock: systemClock, named: 'xinu' },
    get port() {
      return at.port;
    },
  });

void test('link.whole: a phone pairs and talks over the link alone, and is cut off with its revocation', async (t) => {
  const d = await wholeDaemon(t, [{ events: [{ text: 'Good morning.' }, { stop: 'end' }] }]);
  const way = new LinkWay(t, d.root, () => d.mac);
  const at = { port: 0 };
  const phone: ScriptedDevice = clientsOver(t, at).device('phone');
  const { code, qr } = d.host.port('pairing').begin(HOST_LINK);
  await until(() => d.mac.admitted?.code === keyOfCode(code), 'the list');

  // With the key of the code: pairing, and not one route more.
  at.port = (await way.dial(keyOfCode(code))).port;
  const asked = await phone.raw('POST', '/pair/successor', { nonce: phone.nonce() }, { unsigned: true });
  assert.deepEqual([asked.status, asked.body['proofs']], [200, []], 'nothing was restored here');
  const mine = newLinkKey();
  const claimed = await phone.raw('POST', '/pair/complete', phone.claim(qr, { linkPub: mine }), {
    unsigned: true,
  });
  assert.equal(claimed.status, 200);
  const { deviceId = '', daemonPub = '' } = claimed.body as Record<string, string>;
  phone.daemonPub = daemonPub;
  const known = clientsOver(t, at).device('phone');
  Object.assign(known, { sign: d.phone.sign, id: d.phone.id, epoch: d.phone.epoch, daemonPub });
  const tried = await known.raw('GET', '/inbox');
  assert.deepEqual(
    [tried.status, tried.body['code']],
    [401, 'unauthenticated'],
    'also for a device that is paired',
  );
  await assert.rejects(known.connect());
  await phone.raw('POST', '/pair/complete', phone.answerPairing(deviceId, true), { unsigned: true });
  await until(() => d.mac.admitted?.devices.includes(mine) === true, 'its own key on the list');
  assert.equal(d.mac.admitted?.code, undefined);

  // From here on with its own key.
  at.port = (await way.dial(mine)).port;
  await phone.wait();
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const threadId = (thread as { id: string }).id;
  await phone.connect();
  way.cut();
  await until(() => phone.closed !== null, 'the cut');
  await phone.connect();
  const runId = (await phone.send(threadId, 'Good morning'))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(
    d.rows('SELECT id FROM messages WHERE thread_id = ? AND role = ?', threadId, 'owner').length,
    1,
  );

  const stranger = clientsOver(t, await way.dial(newLinkKey())).device('phone');
  const before = way.joined;
  await assert.rejects(stranger.raw('GET', '/inbox'));
  assert.equal(way.joined, before, 'the daemon heard nothing of the stranger');

  const began = performance.now();
  d.host.port('devices').revoke(phone.id, 'host');
  await until(() => way.open === 0, 'the end of its connections');
  assert.ok(performance.now() - began < 1000);
  await assert.rejects(phone.raw('GET', '/inbox'), (e) => !(e instanceof Refused));
  const log = d.lines.join('\n');
  for (const secret of [mine, keyOfCode(code), HOST_LINK.id, 'relay.example', 'gateway.sock'])
    assert.ok(!log.includes(secret), 'a key or an address in the log');
});

void test('link.whole: a daemon that was killed takes its socket back, and gives the list again', async (t) => {
  const root = tempRoot(t);
  const first = program(t, root, await freePort());
  await first.says('"step":"work"');
  let mac = first.helper;
  const way = new LinkWay(t, root, () => mac);
  const at = { port: 0 };
  const phone = clientsOver(t, at).device('phone');
  const begun = await mac.call('daemon.pairing_begin', { link: HOST_LINK });
  await until(() => mac.admitted?.code === keyOfCode(begun.code), 'the list');
  at.port = (await way.dial(keyOfCode(begun.code))).port;
  const mine = newLinkKey();
  // Asks by the key of the code until that is gone, and then by its own.
  await phone.pair(begun.qr, { linkPub: mine }).catch(async () => {
    at.port = (await way.dial(mine)).port;
    await phone.wait();
  });
  at.port = (await way.dial(mine)).port;
  await phone.call('GET', '/inbox');
  first.process.kill('SIGKILL');
  await first.ended;
  await assert.rejects(phone.raw('GET', '/inbox'));

  const second = program(t, root, await freePort());
  mac = second.helper;
  way.follow();
  await until(() => mac.admitted !== null, 'the list of the new start');
  assert.deepEqual(mac.admitted, { devices: [mine] });
  await phone.call('GET', '/inbox');
});

/** The hermetic part of OJ10. Which relay carries a connection is the matter of `xinu-link`; the daemon sees two ways. */
void test('journey.OJ10: the relays change under a conversation, and nothing is lost or doubled', async (t) => {
  const d = await wholeDaemon(t, [
    { events: [{ text: 'One.' }, { stop: 'end' }] },
    { events: [{ text: 'Two.' }, { stop: 'end' }] },
  ]);
  const [ours, free] = ['https://relay.example/', 'https://free.example/'];
  const seen = (freeOn: boolean, ownOn: boolean): Promise<unknown> =>
    d.mac.call('daemon.link_seen', { free, freeOn, ownOn });
  const view = async (device: ScriptedDevice): Promise<LinkView> =>
    (await device.call('GET', '/link')) as unknown as LinkView;

  // A second phone, which talks over the link. It is let in as the first test shows.
  const way = new LinkWay(t, d.root, () => d.mac);
  const at = { port: 0 };
  const phone = clientsOver(t, at).device('phone');
  const { code, qr } = await d.mac.call('daemon.pairing_begin', { link: HOST_LINK });
  await until(() => d.mac.admitted?.code === keyOfCode(code), 'the list');
  at.port = (await way.dial(keyOfCode(code))).port;
  const mine = newLinkKey();
  const claimed = await phone.raw('POST', '/pair/complete', phone.claim(qr, { linkPub: mine }), {
    unsigned: true,
  });
  const { deviceId = '', daemonPub = '' } = claimed.body as Record<string, string>;
  phone.daemonPub = daemonPub;
  await phone.raw('POST', '/pair/complete', phone.answerPairing(deviceId, true), { unsigned: true });
  await until(() => d.mac.admitted?.devices.includes(mine) === true, 'its own key on the list');
  at.port = (await way.dial(mine)).port;
  await phone.wait();

  // The owner enters a relay of their own on the first phone, with the approval key. Xinu Host hears where to go.
  await seen(true, false);
  const authority = d.phone.own({ kind: 'link_relay', url: ours, billDay: 14 }) as unknown as JsonObject;
  await d.phone.change('PUT', '/link/relay', { authority });
  await until(() => d.mac.admitted?.own?.url === ours, 'our relay at Xinu Host');
  await assert.rejects(d.phone.change('PUT', '/link/choice', { choice: 'own', rev: 1 }), {
    code: 'conflict',
  });
  await seen(true, true);
  await phone.connect();

  // The way goes in the middle of a send: the daemon has the message, and the answer never came.
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const threadId = (thread as { id: string }).id;
  const count = (): number =>
    d.rows('SELECT id FROM messages WHERE thread_id = ? AND role = ?', threadId, 'owner').length;
  way.loseAnswers();
  const sending = phone.send(threadId, 'One?');
  sending.catch(() => undefined);
  await until(() => count() === 1, 'the message at the daemon');
  way.cut();
  await assert.rejects(sending);
  assert.equal(phone.outbox().length, 1, 'it has to be sent again');
  await until(() => phone.closed !== null, 'the cut');
  at.port = (await way.dial(mine)).port;
  await phone.connect();
  for (const id of phone.outbox()) await phone.resend(id);
  assert.equal(count(), 1, 'sent again over the other way, and there once');
  const [first] = d.rows('SELECT id FROM runs WHERE thread_id = ?', threadId);
  assert.equal(await d.settled(String(first?.['id'])), 'succeeded', d.lines.slice(-8).join(''));

  // The choice is made on one phone, and the other hears of it and finds it when it was away.
  const rev = (await view(d.phone)).rev;
  await d.phone.change('PUT', '/link/choice', { choice: 'own', rev });
  const heard = (): unknown[] =>
    phone.frames('link.changed').filter(({ frame }) => JSON.stringify(frame).includes('"choice":"own"'));
  await until(() => heard().length > 0, 'the word of the choice');
  way.cut();
  await until(() => phone.closed !== null, 'the second cut');
  await seen(false, true);
  await d.mac.call('daemon.link_choose', { choice: 'auto', rev: rev + 1 });
  await phone.connect();
  const now = await view(phone);
  assert.deepEqual([now.choice, now.freeOn, now.ownOn], ['auto', false, true]);
  assert.deepEqual(now.relays, [
    { kind: 'free', url: free },
    { kind: 'own', url: ours },
  ]);

  const second = (await phone.send(threadId, 'Two?'))['runId'] as string;
  assert.equal(await d.settled(second), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(count(), 2);
  assert.ok(!d.lines.join('\n').includes('.example'), 'no address of a relay in the log');
});

void test('link.path: a data folder whose path is too long for a socket costs the link and nothing else', async (t) => {
  const root = join(dirname(tempRoot(t)), 'x'.repeat(100));
  const d = program(t, root, await freePort());
  const mac = d.helper;
  await d.says('"step":"work"');
  await until(() => mac.admitted !== null, 'the word to Xinu Host');
  assert.deepEqual(mac.admitted, { devices: [], off: TOO_LONG });
  const row = { component: 'link', title: 'Connection', state: 'off', detail: TOO_LONG };
  const { serving, components } = await mac.call('daemon.status', {});
  assert.deepEqual([serving, components?.filter((c) => c.component === 'link')], [true, [row]]);
  await assert.rejects(mac.call('daemon.pairing_begin', { link: HOST_LINK }), {
    code: 'conflict',
    message: TOO_LONG,
  });

  // By the port of this Mac all is as ever.
  const { qr } = await mac.call('daemon.pairing_begin', {});
  const { host } = JSON.parse(qr) as { host: string };
  const clients = new ScriptedClients(t, { port: Number(host.split(':')[1]), clock: systemClock });
  const phone = await clients.device('phone').pair(qr);
  await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const health = (await phone.call('GET', '/health')) as { components: unknown[] };
  assert.ok(health.components.some((c) => JSON.stringify(c) === JSON.stringify(row)));
});

void test('link.path: a code whose way in cannot be opened is not shown, and the next one is', async (t) => {
  const d = await wholeDaemon(t, []);
  const inTheWay = join(d.root, 'run', 'pairing.sock');
  writeFileSync(inTheWay, 'mine');
  await assert.rejects(d.mac.call('daemon.pairing_begin', { link: HOST_LINK }), { code: 'conflict' });
  await until(() => d.mac.admitted !== null && d.mac.admitted.code === undefined, 'the end of the code');
  rmSync(inTheWay);
  const { code } = await d.mac.call('daemon.pairing_begin', { link: HOST_LINK });
  await until(() => d.mac.admitted?.code === keyOfCode(code), 'the next code');
});
