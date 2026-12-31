import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HomeDevice } from '../../src/policy/hard-blocks.ts';
import type { OwnNetwork } from '../../src/web/egress/addresses.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { deviceAt, refusedDevice } from '../../src/web/egress/home-device.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { type EgressCredential, Proxy } from '../../src/web/egress/proxy.ts';
import { HOME } from '../support/example-home.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { FakeNetwork, NONE_HELD, PUBLIC, listener, scratch } from '../support/fake-network.ts';
import { codeIs } from '../support/temp-store.ts';

// R-732: the way out lets one signed device at home through, by its number and its port, and nothing else of the home.

/** The Mac in the air of the home, beside the link of its virtual machines and a tunnel. */
const OWN: OwnNetwork[] = [
  { address: '127.0.0.1', prefix: 8, name: 'lo0' },
  { address: HOME.mac, prefix: 24, name: 'en0' },
  { address: HOME.bridge, prefix: 24, name: 'bridge100' },
  { address: HOME.tunnel, prefix: 24, name: 'utun4' },
];
const NAS: HomeDevice = { host: 'nas', address: HOME.nas, port: 5000 };

test('home_device.number: only what stands beside this Mac in its own cable or air is a device', () => {
  assert.equal(refusedDevice(HOME.router, OWN), null);
  assert.equal(refusedDevice(HOME.nas, OWN), null);
  for (const [address, why] of [
    // The Mac itself, where the services of the bot listen.
    [HOME.mac, 'own_address'],
    [HOME.bridge, 'own_address'],
    [HOME.tunnel, 'own_address'],
    // What a virtual machine or a tunnel reaches.
    [HOME.guest, 'virtual_network'],
    [HOME.peer, 'virtual_network'],
    // Another network, which only the router knows.
    [HOME.away, 'not_beside'],
    [HOME.routed, 'not_beside'],
    // No number of a home at all.
    ...['127.0.0.1', '0.0.0.0', HOME.metadata, HOME.link, HOME.shared, '224.0.0.251'].map(
      (a) => [a, 'private_address'] as const,
    ),
    ...['::1', HOME.linkV6, HOME.uniqueV6, `::ffff:${HOME.nas}`, '45.20.0.1', 'nas'].map(
      (a) => [a, 'private_address'] as const,
    ),
  ] as const)
    assert.equal(refusedDevice(address, OWN), why, address);
  // A network whose name nobody knows is none of the home, nor is one that two ways lead to.
  assert.equal(refusedDevice(HOME.nas, [{ address: HOME.mac, prefix: 24 }]), 'virtual_network');
  const twice = [...OWN, { address: HOME.overlap, prefix: 24, name: 'bridge101' }];
  assert.equal(refusedDevice(HOME.nas, twice), 'virtual_network');
});

test('home_device.name: it is looked up only where the owner wrote it, and one bad answer refuses it', async () => {
  const asked: string[] = [];
  const at = (url: string, answers: string[] | null): Promise<HomeDevice | null> =>
    deviceAt(new URL(url), new URL(url).hostname, {
      own: OWN,
      resolve:
        answers === null
          ? null
          : (host) => {
              asked.push(host);
              return Promise.resolve(answers);
            },
    });
  assert.deepEqual(await at('http://nas:5000/', [HOME.nas]), NAS);
  assert.deepEqual(asked, ['nas']);
  // The other kind of number is left aside, for a home has both.
  assert.deepEqual(await at('http://nas:5000/', [HOME.linkV6, HOME.nas]), NAS);
  assert.equal(await at('http://nas:5000/', null), null);
  assert.deepEqual(await at(`http://${HOME.nas}:5000/`, null), { ...NAS, host: HOME.nas });
  assert.deepEqual(await at('https://router.example.lan/', [HOME.router]), {
    ...{ host: 'router.example.lan', address: HOME.router, port: 443 },
  });
  for (const answers of [
    [],
    ['127.0.0.1'],
    [HOME.mac],
    [HOME.metadata],
    [HOME.guest],
    [PUBLIC.a],
    [HOME.nas, '127.0.0.1'],
    [HOME.nas, PUBLIC.a],
  ])
    assert.equal(await at('http://nas:5000/', answers), null, answers.join());
  // A site of the web is none, also when its name leads into the home.
  assert.equal(await at('https://shop.example.com/', [HOME.nas]), null);
  assert.equal(await at(`ftp://${HOME.nas}/`, null), null);
});

function lab(t: TestContext) {
  const [net, clock] = [new FakeNetwork(), new FakeClock()];
  net.near = [...OWN];
  const s = { paused: false };
  const log = new EgressLog({ path: join(scratch(t), 'egress.jsonl'), clock, room: () => undefined });
  const dialer = new Dialer({ net, clock, log, paused: () => s.paused });
  let n = 0;
  const proxy = new Proxy({
    ...{ dialer, log, newId: () => `egr_${++n}`, paused: () => s.paused, ports: NONE_HELD },
    localEndpoint: () => null,
    deviceAt: (url, isNamed) => dialer.deviceAt(url, isNamed),
  });
  t.after(() => {
    proxy.stop();
    dialer.closeAll();
    log.close();
  });
  return { net, dialer, proxy, s };
}

test('home_device.dial: the signed number is reached without a look-up, and looked at anew each time', async (t) => {
  const x = lab(t);
  const nas = await listener(t);
  x.net.places.set(`${HOME.nas}:5000`, nas.port);
  // By now the name leads to the Mac itself. Nobody asks it.
  x.net.names.set('nas', ['127.0.0.1']);
  const chrome = { client: 'chrome', credentialId: 'c', runId: 'run_1', home: NAS } as const;
  const s = await x.dialer.connect('nas', 5000, chrome);
  assert.deepEqual([x.net.asked, x.net.opened], [[], [`${HOME.nas}:5000`]]);
  for (const [host, port] of [
    ['nas', 5001],
    ['nas', 22],
    [HOME.nas, 5000],
    [HOME.router, 80],
    ['localhost', 5000],
    ['site.example', 443],
  ] as const)
    await assert.rejects(x.dialer.connect(host, port, chrome), codeIs('policy_blocked'), `${host}:${port}`);
  // Nobody but Chrome has this way.
  for (const client of ['fetch', 'child'] as const)
    await assert.rejects(x.dialer.connect('nas', 5000, { ...chrome, client }), codeIs('policy_blocked'));
  // A pause cuts what stands.
  const cut = once(s, 'close');
  x.dialer.closeAll();
  await cut;
  // The Mac is in another network now, or has got that number itself.
  for (const near of [
    [{ address: HOME.away, prefix: 24, name: 'en0' }],
    [{ address: HOME.nas, prefix: 24, name: 'en0' }],
  ]) {
    x.net.near = near;
    await assert.rejects(x.dialer.connect('nas', 5000, chrome), codeIs('policy_blocked'));
  }
  assert.equal(x.net.opened.length, 1);
  assert.deepEqual(x.net.asked, []);
});

test('home_device.proxy: one credential, one device, and every other one stays as closed as it was', async (t) => {
  const x = lab(t);
  const nas = await listener(t);
  const site = await listener(t);
  x.net.places.set(`${HOME.nas}:5000`, nas.port).set(HOME.router, nas.port).set(PUBLIC.a, site.port);
  x.net.names.set('site.example', [PUBLIC.a]);
  const status = async (c: EgressCredential, to: string): Promise<number> => {
    const s = connect({ host: '127.0.0.1', port: c.port });
    t.after(() => s.destroy());
    s.on('error', () => undefined);
    const login = Buffer.from(`${c.username}:${c.password}`).toString('base64');
    s.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
    const [first] = (await once(s, 'data')) as [Buffer];
    return Number(first.toString('latin1').split(' ')[1]);
  };
  const device = await x.proxy.issue({ client: 'chrome', runId: 'run_1', home: NAS });
  const web = await x.proxy.issue({ client: 'chrome', runId: 'run_1' });
  assert.equal(await status(device, 'nas:5000'), 200);
  // From the page of the device nothing leaves the home, and no other thing at home is reached.
  for (const to of ['nas:80', `${HOME.nas}:5000`, `${HOME.router}:80`, '127.0.0.1:5000', 'site.example:443'])
    assert.equal(await status(device, to), 403, to);
  // A page of the web in the same run is no nearer to the device.
  for (const to of ['nas:5000', `${HOME.nas}:5000`]) assert.equal(await status(web, to), 403, to);
  assert.equal(await status(web, 'site.example:443'), 200);
  assert.equal(nas.got(), 1);

  await assert.rejects(
    x.proxy.issue({ client: 'child', runId: 'run_1', home: NAS }),
    codeIs('invalid_argument'),
  );
  await assert.rejects(x.proxy.issue({ client: 'chrome', home: NAS }), codeIs('invalid_argument'));
  x.net.names.set('nas', [HOME.nas]);
  assert.deepEqual(await x.proxy.deviceAt(new URL('http://nas:5000/x'), true), NAS);
  assert.equal(await x.proxy.deviceAt(new URL('http://nas:5000/x'), false), null);
  x.s.paused = true;
  assert.equal(await x.proxy.deviceAt(new URL('http://nas:5000/x'), true), null);
});
