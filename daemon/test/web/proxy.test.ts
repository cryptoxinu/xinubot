import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import { type AddressInfo, type Socket, connect } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Dialer } from '../../src/web/egress/dialer.ts';
import {
  gatewayIn,
  isOutside,
  outerAddressIn,
  ownAddressesIn,
  seenIn,
} from '../../src/web/egress/home-address.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { type EgressCredential, PRIME_HOST, Proxy } from '../../src/web/egress/proxy.ts';
import { until } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { FakeNetwork, NONE_HELD, PUBLIC, listener, scratch } from '../support/fake-network.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { codeIs } from '../support/temp-store.ts';

function lab(t: TestContext) {
  const path = join(scratch(t), 'egress.jsonl');
  const [net, clock] = [new FakeNetwork(), new FakeClock()];
  const s = { paused: false, endpoint: null as { host: string; port: number } | null };
  const log = new EgressLog({ path, clock, room: () => undefined });
  const dialer = new Dialer({ net, clock, log, paused: () => s.paused });
  let n = 0;
  const proxy = new Proxy({
    ...{ dialer, log, newId: () => `egr_${++n}`, paused: () => s.paused },
    ports: NONE_HELD,
    localEndpoint: (entry) => (entry === 'work/local' ? s.endpoint : null),
  });
  t.after(() => {
    proxy.stop();
    dialer.closeAll();
    log.close();
  });
  const text = (): string => readFileSync(path, 'utf8');
  const last = (): Record<string, unknown> =>
    JSON.parse(text().trimEnd().split('\n').at(-1) ?? '{}') as Record<string, unknown>;
  return { net, clock, dialer, proxy, s, text, last };
}

const basic = (user: string, password: string): string =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const loginOf = (c: EgressCredential): string => basic(c.username, c.password);

/** Sends one head to the proxy and gives the status, with the socket that is left. */
async function said(
  t: TestContext,
  port: number,
  head: string,
): Promise<{ status: number; s: Socket; all: string }> {
  const s = connect({ host: '127.0.0.1', port });
  t.after(() => s.destroy());
  s.on('error', () => undefined);
  s.write(head);
  const [first] = (await once(s, 'data')) as [Buffer];
  const all = first.toString('latin1');
  return { status: Number(all.split(' ')[1]), s, all };
}
const tunnel = (t: TestContext, c: EgressCredential, to: string, login: string | null = loginOf(c)) =>
  said(
    t,
    c.port,
    `CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n${login === null ? '' : `Proxy-Authorization: ${login}\r\n`}\r\n`,
  );

async function web(
  t: TestContext,
): Promise<{ server: Server; port: number; heads: Record<string, unknown>[] }> {
  const heads: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    heads.push({ url: req.url, method: req.method, ...req.headers });
    res.writeHead(200, { 'x-site': 'yes', 'keep-alive': 'timeout=5' }).end('a page');
  });
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { server, port: (server.address() as AddressInfo).port, heads };
}

test('proxy.auth', async (t) => {
  const x = lab(t);
  const site = await listener(t);
  x.net.places.set(PUBLIC.a, site.port);
  x.net.names.set('site.example', [PUBLIC.a]);
  assert.equal(x.proxy.listening, false);
  const chrome = await x.proxy.issue({ client: 'chrome' });
  const child = await x.proxy.issue({ client: 'child', runId: 'run_1', allowedHosts: ['site.example'] });
  assert.equal(chrome.port, child.port);
  assert.ok(Buffer.from(chrome.password, 'base64url').length >= 32);

  const wrong = [
    ...[
      null,
      '',
      'Basic',
      'Basic !!',
      basic(chrome.username, ''),
      basic(chrome.username, `${chrome.password}x`),
    ],
    // The secret of another client.
    ...[basic(chrome.username, child.password), basic('', chrome.password), `Bearer ${chrome.password}`],
  ];
  for (const login of wrong) {
    const r = await tunnel(t, chrome, 'site.example:443', login);
    assert.equal(r.status, 407, String(login));
    // Nothing else is said: not what the address is worth, and not who we are.
    assert.match(
      r.all,
      /^HTTP\/1\.1 407 [^\r]+\r\nProxy-Authenticate: Basic realm="xinu"\r\nContent-Length: 0\r\n/,
    );
    const plain = await said(
      t,
      chrome.port,
      `GET http://site.example/ HTTP/1.1\r\nHost: site.example\r\n\r\n`,
    );
    assert.equal(plain.status, 407);
  }
  assert.deepEqual([site.got(), x.net.asked], [0, []]);

  const good = await tunnel(t, chrome, 'site.example:443');
  assert.equal(good.status, 200);
  good.s.write('ping');
  assert.equal(String((await once(good.s, 'data'))[0]), 'ping');
  // Taking the credential back ends what it has open, and nobody else's.
  const other = await tunnel(t, child, 'site.example:443');
  assert.equal(other.status, 200);
  const cut = once(good.s, 'close');
  x.proxy.revoke(chrome.id);
  await cut;
  assert.equal((await tunnel(t, chrome, 'site.example:443')).status, 407);
  other.s.write('still');
  assert.equal(String((await once(other.s, 'data'))[0]), 'still');
  // With the last one the port closes.
  x.proxy.revoke(child.id);
  assert.equal(x.proxy.listening, false);
  await once(other.s, 'close');
  await assert.rejects(tunnel(t, child, 'site.example:443'));
  assert.ok(!x.text().includes(chrome.password) && !x.text().includes(child.password));
});

test('proxy.allowed_hosts', async (t) => {
  const x = lab(t);
  const site = await listener(t);
  for (const name of ['site.example', 'sub.site.example', 'other.example']) x.net.names.set(name, [PUBLIC.a]);
  x.net.places.set(PUBLIC.a, site.port);
  const child = await x.proxy.issue({ client: 'child', allowedHosts: ['Site.example.'] });
  const none = await x.proxy.issue({ client: 'container' });
  const chrome = await x.proxy.issue({ client: 'chrome' });
  const status = async (c: EgressCredential, to: string): Promise<number> => (await tunnel(t, c, to)).status;
  assert.equal(await status(child, 'site.example:443'), 200);
  assert.equal(await status(child, 'SITE.example:80'), 200);
  for (const to of ['sub.site.example:443', 'other.example:443', `${PUBLIC.a}:443`, 'site.example:22'])
    assert.equal(await status(child, to), 403, to);
  assert.deepEqual([x.last()['reason'], x.last()['host']], ['port', 'site.example']);
  assert.equal(await status(none, 'site.example:443'), 403);
  // Chrome goes to any port of a public address, and to no other address.
  assert.equal(await status(chrome, 'other.example:8443'), 200);
  for (const to of ['127.0.0.1:443', 'localhost:80', '[::1]:443', '0x7f.1:443', '169.254.169.254:80'])
    assert.equal(await status(chrome, to), 403, to);
  for (const to of ['site.example', 'site.example:99999999', ':443', 'https://site.example/'])
    assert.equal(await status(chrome, to), 400, to);
  await assert.rejects(x.proxy.issue({ client: 'child', allowedHosts: ['a/b'] }), codeIs('invalid_argument'));
});

test('proxy.primed: the reserved name is answered here, to Chrome alone and only with the credential', async (t) => {
  const x = lab(t);
  const chrome = await x.proxy.issue({ client: 'chrome' });
  const child = await x.proxy.issue({ client: 'child', allowedHosts: [PRIME_HOST] });
  const get = (login: string | null) =>
    said(
      t,
      chrome.port,
      `GET http://${PRIME_HOST}/ HTTP/1.1\r\nHost: x\r\n${login === null ? '' : `Proxy-Authorization: ${login}\r\n`}\r\n`,
    );
  assert.equal((await get(null)).status, 407);
  assert.equal((await get(basic(chrome.username, 'wrong'))).status, 407);
  assert.equal((await get(loginOf(chrome))).status, 200);
  assert.notEqual((await get(loginOf(child))).status, 200);
  assert.deepEqual([x.net.asked, x.net.opened], [[PRIME_HOST], []], 'nothing was reached for it');
});

test('proxy.refused_hosts: Chrome does not get them, and the log names each once', async (t) => {
  const x = lab(t);
  const site = await listener(t);
  for (const name of ['ads.example', 'site.example']) x.net.names.set(name, [PUBLIC.a]);
  x.net.places.set(PUBLIC.a, site.port);
  let on = true;
  const refuses = (host: string): boolean => on && host === 'ads.example';
  const chrome = await x.proxy.issue({ client: 'chrome', refuses });
  for (let i = 0; i < 3; i++) assert.equal((await tunnel(t, chrome, 'ADS.example:443')).status, 403);
  assert.equal(x.text().match(/advertising/g)?.length, 1);
  assert.equal((await tunnel(t, chrome, 'site.example:443')).status, 200);
  on = false;
  assert.equal((await tunnel(t, chrome, 'ads.example:443')).status, 200);
  await assert.rejects(x.proxy.issue({ client: 'child', refuses }), codeIs('invalid_argument'));
});

test('proxy.home_address: no page reaches the address of the home itself', async (t) => {
  const x = lab(t);
  const site = await listener(t);
  x.net.places.set(PUBLIC.a, site.port).set(PUBLIC.b, site.port);
  x.net.names.set('home.example', [PUBLIC.b]);
  let known = [PUBLIC.b];
  let asked = 0;
  x.net.home = () => {
    asked += 1;
    return Promise.resolve(known);
  };
  const chrome = await x.proxy.issue({ client: 'chrome' });
  const status = async (to: string): Promise<number> => (await tunnel(t, chrome, to)).status;
  assert.equal(await status(`${PUBLIC.b}:443`), 403);
  assert.equal(await status('home.example:80'), 403);
  assert.equal(await status(`${PUBLIC.a}:443`), 200);
  assert.equal(asked, 1);
  // Later nobody answers. The last one known stays refused.
  known = [];
  await x.clock.advance(11 * 60_000);
  assert.equal(await status(`${PUBLIC.b}:443`), 403);
  assert.equal(asked, 2);
  assert.equal(
    gatewayIn('   route to: default\n    gateway: 192.168.7.1\n  interface: en0\n'),
    '192.168.7.1',
  );
  assert.equal(gatewayIn('gateway: link#4'), null);
  assert.equal(outerAddressIn(Uint8Array.of(0, 128, 0, 0, 0, 0, 0, 9, 45, 20, 0, 2)), PUBLIC.b);
  assert.equal(outerAddressIn(Uint8Array.of(0, 128, 0, 3, 0, 0, 0, 9, 45, 20, 0, 2)), null);
  assert.deepEqual(ownAddressesIn('{"Self":{"Addrs":["45.20.0.2:41641","[2a00::1]:41641","x"]}}'), [
    PUBLIC.b,
    '2a00::1',
  ]);
  assert.deepEqual(ownAddressesIn('no json'), []);
  assert.deepEqual(seenIn('{"UDP":true,"GlobalV4":"45.20.0.2:41641","GlobalV6":"[2a00::1]:41641"}'), [
    PUBLIC.b,
    '2a00::1',
  ]);
  assert.deepEqual([seenIn('{"UDP":false,"GlobalV4":"","GlobalV6":""}'), seenIn('no json')], [[], []]);
  assert.deepEqual([PUBLIC.b, '192.168.1.5', '100.100.100.100', '2a00::1'].map(isOutside), [
    ...[true, false, false, false],
  ]);
});

test('proxy.home_address: in another network it is asked for at once, and what only the home knows is not known', async (t) => {
  const x = lab(t);
  let [known, asked] = [[PUBLIC.b], 0];
  x.net.home = () => {
    asked += 1;
    return Promise.resolve(known);
  };
  x.net.near = [{ address: '192.168.1.5', prefix: 24 }];
  assert.equal(await x.dialer.knowsHome(), true);
  assert.equal(await x.dialer.knowsHome(), true);
  assert.equal(asked, 1);
  x.net.near = [{ address: '10.8.0.5', prefix: 24 }];
  // A router behind another router names an address that is none of the internet.
  known = ['192.168.1.77'];
  assert.equal(await x.dialer.knowsHome(), false);
  assert.equal(asked, 2);
  const site = await listener(t);
  x.net.places.set(PUBLIC.a, site.port).set(PUBLIC.b, site.port);
  const chrome = await x.proxy.issue({ client: 'chrome' });
  assert.equal((await tunnel(t, chrome, `${PUBLIC.b}:443`)).status, 403, 'the last one stays refused');
  assert.equal((await tunnel(t, chrome, `${PUBLIC.a}:443`)).status, 200);
  x.net.home = () => Promise.reject(new Error('no'));
  await x.clock.advance(11 * 60_000);
  assert.equal(await x.dialer.knowsHome(), false);
});

test('proxy.plain_http', async (t) => {
  const x = lab(t);
  const site = await web(t);
  x.net.places.set(PUBLIC.a, site.port);
  x.net.names.set('site.example', [PUBLIC.a]);
  const c = await x.proxy.issue({ client: 'child', allowedHosts: ['site.example'] });
  const get = (url: string, more = '') =>
    said(
      t,
      c.port,
      `GET ${url} HTTP/1.1\r\nHost: lie.example\r\nProxy-Authorization: ${loginOf(c)}\r\n${more}\r\n`,
    );
  const r = await get(
    'http://site.example/a?q=secret',
    'Connection: X-Hop\r\nX-Hop: 1\r\nAccept: text/plain\r\n',
  );
  assert.equal(r.status, 200);
  assert.match(r.all, /x-site: yes/i);
  assert.doesNotMatch(r.all, /timeout=5/);
  // The site sees the request, and neither our secret nor what was meant for the proxy.
  const { url, host, accept, ...rest } = site.heads[0] ?? {};
  assert.deepEqual([url, host, accept], ['/a?q=secret', 'site.example', 'text/plain']);
  assert.deepEqual(Object.keys(rest).sort(), ['connection', 'method']);
  // The log says where, and never what.
  await until('the line ends', () => Number(x.last()['bytesIn']) > 0);
  assert.ok(!x.text().includes('secret') && !x.text().includes('/a'));
  for (const url of ['/a', 'https://site.example/', 'http://u:p@site.example/', 'ftp://site.example/'])
    assert.equal((await get(url)).status, 400, url);
  assert.equal((await get('http://127.0.0.1/')).status, 403);
  assert.equal(site.heads.length, 1);
});

test('proxy.local_endpoint', async (t) => {
  const x = lab(t);
  const model = await listener(t);
  x.net.places.set('127.0.0.1:11434', model.port).set('127.0.0.1:9000', model.port);
  const ask = { client: 'runtime', localEndpoint: 'work/local' } as const;
  // Nobody has confirmed it yet.
  await assert.rejects(x.proxy.issue(ask), codeIs('policy_blocked'));
  x.s.endpoint = { host: '127.0.0.1', port: 11_434 };
  await assert.rejects(x.proxy.issue({ ...ask, client: 'chrome' }), codeIs('policy_blocked'));
  await assert.rejects(x.proxy.issue({ ...ask, localEndpoint: 'work/other' }), codeIs('policy_blocked'));
  const runtime = await x.proxy.issue(ask);
  assert.equal((await tunnel(t, runtime, '127.0.0.1:11434')).status, 200);
  assert.equal((await tunnel(t, runtime, '127.0.0.1:9000')).status, 403);
  assert.equal((await tunnel(t, runtime, 'localhost:11434')).status, 403);
  // One that does not name it gets nothing on this Mac, and neither does this one once the entry is gone.
  const plain = await x.proxy.issue({ client: 'child', allowedHosts: ['127.0.0.1'] });
  assert.equal((await tunnel(t, plain, '127.0.0.1:11434')).status, 403);
  x.s.endpoint = null;
  assert.equal((await tunnel(t, runtime, '127.0.0.1:11434')).status, 403);
  assert.equal(model.got(), 1);
});

test('proxy.pause', async (t) => {
  const x = lab(t);
  const site = await listener(t);
  x.net.places.set(PUBLIC.a, site.port);
  x.net.names.set('site.example', [PUBLIC.a]);
  const c = await x.proxy.issue({ client: 'chrome' });
  const { s } = await tunnel(t, c, 'site.example:443');
  const closed = once(s, 'close');
  x.s.paused = true;
  x.proxy.cutAll();
  x.dialer.closeAll();
  await closed;
  assert.equal((await tunnel(t, c, 'site.example:443')).status, 503);
  await assert.rejects(x.proxy.issue({ client: 'chrome' }), codeIs('paused'));
  x.s.paused = false;
  assert.equal((await tunnel(t, c, 'site.example:443')).status, 200);
  x.proxy.stop();
  await assert.rejects(x.proxy.issue({ client: 'chrome' }), codeIs('tool_failed'));
});

test(
  'proxy.child_only_way_out: a child in the sandbox reaches its hosts by the proxy, and nothing else',
  ON_MAC,
  async (t) => {
    const x = lab(t);
    const box = sandboxLab(t);
    const site = createServer((q, r) => r.end(`hello from ${String(q.headers.host)}\n`));
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    t.after(() => site.close());
    for (const name of ['good.example.com', 'other.example.com']) x.net.names.set(name, [PUBLIC.a]);
    x.net.places.set(PUBLIC.a, (site.address() as AddressInfo).port);
    // Something else that listens on this Mac.
    const near = await listener(t);
    const proxy = await x.proxy.issue({ client: 'child', allowedHosts: ['good.example.com'] });
    const script = `
    /usr/bin/curl -s -m 5 http://good.example.com/
    /usr/bin/curl -s -m 5 -p http://good.example.com:80/
    /usr/bin/curl -s -m 5 -f http://other.example.com/ && echo other
    /usr/bin/curl -s -m 5 -f http://127.0.0.1:${near.port}/ && echo through
    /usr/bin/curl -s -m 5 --noproxy '*' http://127.0.0.1:${near.port}/ && echo near
    (exec 5<>/dev/tcp/127.0.0.1/${near.port}) 2>/dev/null && echo tcp
    (exec 5<>/dev/tcp/45.20.0.1/80) 2>/dev/null && echo direct
    (echo x > /dev/udp/127.0.0.1/${proxy.port}) 2>/dev/null && echo udp
    /usr/bin/dscacheutil -q host -a name example.com | grep -q address && echo name
    /usr/bin/perl -MSocket -e 'socket(S,PF_INET,SOCK_STREAM,0) or exit 1; bind(S,sockaddr_in(0,INADDR_ANY)) or exit 1; listen(S,1) or exit 1' && echo listens
    echo end`;
    const r = await box.run(script, { proxy });
    assert.equal(r.text, 'hello from good.example.com\nhello from good.example.com\nend\n');
    assert.equal(near.got(), 0);

    // With its credential taken back, or none given, the same child has no network.
    x.proxy.revoke(proxy.id);
    assert.equal((await box.run(script, { proxy })).text, 'end\n');
    assert.equal((await box.run(script)).text, 'end\n');
    assert.ok(!r.text.includes(proxy.password));
  },
);

test(
  'proxy.package_sources: no credential opens a source of packages, however the install is worded',
  ON_MAC,
  async (t) => {
    const x = lab(t);
    const sources = [
      'registry.npmjs.org',
      'pypi.org',
      'files.pythonhosted.org',
      'static.crates.io',
      'NPMJS.org.',
      ...['codeload.github.com', 'raw.githubusercontent.com', 'api.nuget.org', 'conda.anaconda.org'],
      ...['cdn.jsdelivr.net', 'unpkg.com', 'quay.io', 'formulae.brew.sh', 'proxy.golang.org'],
    ];
    for (const client of ['child', 'runtime', 'container'] as const)
      for (const host of sources)
        await assert.rejects(
          x.proxy.issue({ client, allowedHosts: ['good.example.com', host] }),
          codeIs('policy_blocked'),
          `${client} ${host}`,
        );
    assert.equal(x.proxy.listening, false);

    const site = createServer((_, r) => r.end('a package\n'));
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    t.after(() => site.close());
    for (const name of ['good.example.com', 'registry.npmjs.org']) x.net.names.set(name, [PUBLIC.a]);
    x.net.places.set(PUBLIC.a, (site.address() as AddressInfo).port);
    const proxy = await x.proxy.issue({ client: 'child', allowedHosts: ['good.example.com'] });
    // Nothing in these words says that it is an install.
    const r = await sandboxLab(t).run(
      `a=regi; b=stry.npm; c=js.org
    /usr/bin/curl -s -m 5 -f "http://$a$b$c/left-pad" || echo refused
    /usr/bin/curl -s -m 5 -f http://good.example.com/`,
      { proxy },
    );
    assert.equal(r.text, 'refused\na package\n');
  },
);
