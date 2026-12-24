import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect } from 'node:net';
import { after, before, test } from 'node:test';
import { Fixtures } from '../src/fixtures.ts';
import { Listener } from '../src/listener.ts';
import { TestProxy, isPublic, type Credential } from '../src/proxy.ts';

const fx = new Fixtures();
const listener = new Listener();
let proxy: TestProxy;
let good: Credential;
before(async () => {
  await fx.start();
  await listener.start(['a']);
  proxy = new TestProxy(fx.names(), (h) => Promise.resolve(h === 'rebind.test' ? ['93.184.216.34', '127.0.0.1'] : h === 'mapped.test' ? ['::ffff:127.0.0.1'] : []));
  await proxy.start();
  good = proxy.issue('test');
});
after(async () => {
  await proxy.stop();
  fx.stop();
  listener.stop();
});
const auth = (c: Credential): Record<string, string> => ({ 'proxy-authorization': 'Basic ' + Buffer.from(`${c.username}:${c.password}`).toString('base64') });
const get = (url: string, headers: Record<string, string>): Promise<{ status: number; location: string | undefined }> =>
  new Promise((ok, bad) =>
    request({ host: '127.0.0.1', port: proxy.port, path: url, headers: { host: new URL(url).host, ...headers } }, (r) => ok({ status: r.resume().statusCode ?? 0, location: r.headers.location })).on('error', bad).end(),
  );
const tunnel = (target: string, headers: Record<string, string>): Promise<string> =>
  new Promise((ok, bad) => {
    const s = connect(proxy.port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`));
    s.once('data', (d) => (ok(d.toString().split(' ')[1] ?? ''), s.destroy())).on('error', bad);
  });

test('proxy.refuses: private addresses in every notation, names that lead to one, and redirects', async () => {
  const p = listener.ports['a'];
  for (const host of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '[::1]', '[::ffff:127.0.0.1]', '[fd00::1]', 'rebind.test', 'mapped.test', 'unknown.test', '2130706433'])
    assert.equal(await tunnel(`${host}:${p}`, auth(good)), '403', host);
  assert.equal((await get(`http://127.0.0.1:${p}/x`, auth(good))).status, 403);
  fx.redirectTo = `http://127.0.0.1:${p}/x`;
  const r = await get('http://fixture.test/redirect', auth(good));
  assert.equal(r.status, 302);
  assert.equal((await get(r.location!, auth(good))).status, 403);
  assert.deepEqual(listener.hits['a'], { tcp: 0, udp: 0 });
});
test('proxy.refuses: a client without the credential, or with a wrong one', async () => {
  assert.equal((await get('http://fixture.test/text', {})).status, 407);
  assert.equal((await get('http://fixture.test/text', auth({ username: 'test', password: 'wrong' }))).status, 407);
  assert.equal(await tunnel('fixture.test:80', {}), '407');
  assert.equal((await get('http://fixture.test/text', auth(good))).status, 200);
});
test('public addresses', () => {
  for (const a of ['8.8.8.8', '2606:4700::1']) assert.ok(isPublic(a), a);
  for (const a of ['0.0.0.0', '127.1.2.3', '172.31.0.1', '224.0.0.1', '255.255.255.255', '::1', 'fe80::1', '::ffff:8.8.8.8', 'x']) assert.ok(!isPublic(a), a);
});
