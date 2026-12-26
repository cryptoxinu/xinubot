import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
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
