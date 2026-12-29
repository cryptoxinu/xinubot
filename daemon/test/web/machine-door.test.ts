import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { type Socket, connect } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { type Login, type PaceWord, PRIME_HOST, Proxy, type ProxyParts } from '../../src/web/egress/proxy.ts';
import { until } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { FakeNetwork, NONE_HELD, PUBLIC, listener, scratch } from '../support/fake-network.ts';
import { codeIs } from '../support/temp-store.ts';

function lab(t: TestContext, o: { hasDoor?: boolean; ports?: ProxyParts['ports']; from?: number } = {}) {
  const folder = scratch(t);
  const [path, socket] = [join(folder, 'egress.jsonl'), join(folder, 'web.sock')];
  const [net, clock] = [new FakeNetwork(), new FakeClock()];
  const s = { paused: false };
  const log = new EgressLog({ path, clock, room: () => undefined });
  const dialer = new Dialer({ net, clock, log, paused: () => s.paused });
  // `from`: in life no two proxies give out the same name.
  let n = o.from ?? 0;
  const proxy = new Proxy({
    ...{ dialer, log, newId: () => `egr_${++n}`, paused: () => s.paused, localEndpoint: () => null },
    ports: o.ports ?? NONE_HELD,
    ...(o.hasDoor === false ? {} : { socket }),
  });
  t.after(() => {
    proxy.stop();
    dialer.closeAll();
    log.close();
  });
  const lines = (): Record<string, unknown>[] =>
    readFileSync(path, 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { net, clock, dialer, proxy, s, lines, socket };
}

/** Asks for a tunnel, at the socket or at a port of this Mac, and gives the status with what is left. */
async function tunnel(
  t: TestContext,
  at: string | number,
  who: Login,
  to: string,
): Promise<{ status: number; s: Socket }> {
  const s = typeof at === 'string' ? connect({ path: at }) : connect({ host: '127.0.0.1', port: at });
  t.after(() => s.destroy());
  s.on('error', () => undefined);
  const login = Buffer.from(`${who.username}:${who.password}`).toString('base64');
  s.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
  const [first] = (await once(s, 'data')) as [Buffer];
  return { status: Number(first.toString('latin1').split(' ')[1]), s };
}

async function site(t: TestContext, x: ReturnType<typeof lab>, ...names: string[]) {
  const there = await listener(t);
  for (const name of names) x.net.names.set(name, [PUBLIC.a]);
  x.net.places.set(PUBLIC.a, there.port);
  return there;
}

test('relay.no_port: the guest gets out while no port of this Mac listens for it', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example');
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  assert.deepEqual(Object.keys(mac).sort(), ['id', 'password', 'username'], 'it names no place');
  assert.deepEqual([x.proxy.isOpen('port'), x.proxy.isOpen('socket')], [false, true]);
  assert.equal(statSync(x.socket).mode & 0o777, 0o600);
  const { status, s } = await tunnel(t, x.socket, mac, 'site.example:443');
  assert.equal(status, 200);
  s.write('ping');
  assert.equal(String((await once(s, 'data'))[0]), 'ping');
});

test('proxy.primed: the bot’s Mac tries its way out at the reserved name, and nothing is reached for it', async (t) => {
  const x = lab(t);
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const ask = async (who: Login): Promise<string> => {
    const s = connect({ path: x.socket });
    t.after(() => s.destroy());
    const login = Buffer.from(`${who.username}:${who.password}`).toString('base64');
    s.write(`GET http://${PRIME_HOST}/ HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
    return String((await once(s, 'data'))[0]).slice(0, 12);
  };
  assert.equal(await ask({ ...mac, password: 'wrong' }), 'HTTP/1.1 407');
  assert.equal(await ask(mac), 'HTTP/1.1 200');
  assert.deepEqual([x.net.asked, x.net.opened], [[], []]);
});

test('relay.no_port: a credential opens its own door only', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example');
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const chrome = await x.proxy.issue({ client: 'chrome' });
  assert.equal((await tunnel(t, x.socket, mac, 'site.example:443')).status, 200);
  assert.equal((await tunnel(t, chrome.port, chrome, 'site.example:443')).status, 200);
  // Every program of this Mac reaches the port.
  assert.equal((await tunnel(t, chrome.port, mac, 'site.example:443')).status, 407);
  assert.equal((await tunnel(t, x.socket, chrome, 'site.example:443')).status, 407);
});

test('shell.guest_hosts: a job reaches the hosts of its project and no other, and goes on under the next daemon', async (t) => {
  const x = lab(t);
  const there = ['site.example', 'registry.npmjs.org', 'other.example'];
  await site(t, x, ...there);
  const hosts = ['site.example', 'registry.npmjs.org'];
  const { digest, ...job } = await x.proxy.issueToWork({ runId: 'run_1', hosts });
  const status = async (door: typeof x, who: Login, to: string): Promise<number> =>
    (await tunnel(t, door.socket, who, to)).status;
  assert.deepEqual(
    [await status(x, job, 'site.example:443'), await status(x, job, 'registry.npmjs.org:443')],
    [200, 200],
  );
  assert.equal(await status(x, job, 'other.example:443'), 403);
  assert.equal(await status(x, job, 'site.example:22'), 403);
  assert.ok(x.lines().every((l) => l['client'] === 'machine_shell'));

  const next = lab(t, { from: 100 });
  await site(t, next, ...there);
  await next.proxy.issueToMachine({ space: 'work' });
  assert.equal(await status(next, job, 'site.example:443'), 407, 'nobody knows it yet');
  await next.proxy.keepWork({ runId: 'run_1', hosts, kept: { id: job.id, digest } });
  assert.equal(await status(next, job, 'site.example:443'), 200);
  assert.equal(await status(next, { ...job, password: 'wrong' }, 'site.example:443'), 407);
  assert.equal(await status(next, job, 'other.example:443'), 403);
  next.proxy.revoke(job.id);
  assert.equal(await status(next, job, 'site.example:443'), 407);
});

test('shell.guest_refused: a server of a plug-in is told of by each place once that it may not reach', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example');
  const refused: string[] = [];
  const job = await x.proxy.issueToWork({ hosts: ['site.example'], refused: (host) => refused.push(host) });
  const status = async (to: string): Promise<number> => (await tunnel(t, x.socket, job, to)).status;
  for (const to of ['other.example:443', 'other.example:443', 'third.example:443'])
    assert.equal(await status(to), 403);
  assert.equal(await status('site.example:443'), 200);
  assert.deepEqual(refused, ['other.example', 'third.example']);
});

test('relay.no_port: what a crash left in its place goes, and what is no socket stays and stops it', async (t) => {
  const x = lab(t);
  writeFileSync(x.socket, 'a file of somebody');
  await assert.rejects(x.proxy.issueToMachine({ space: 'work' }), codeIs('tool_failed'));
  assert.equal(readFileSync(x.socket, 'utf8'), 'a file of somebody');
  assert.equal(x.proxy.listening, false);
  const none = lab(t, { hasDoor: false });
  await assert.rejects(none.proxy.issueToMachine({ space: 'work' }), codeIs('unsupported'));
  const long = scratch(t);
  mkdirSync(join(long, 'x'.repeat(90)));
  const far = new Proxy({
    ...{ dialer: { connect: () => Promise.reject(new Error('no')) }, log: {} as EgressLog },
    ...{ newId: () => 'e', paused: () => false, localEndpoint: () => null },
    ports: NONE_HELD,
    socket: join(long, 'x'.repeat(90), 'web.sock'),
  });
  await assert.rejects(far.issueToMachine({ space: 'work' }), codeIs('tool_failed'));
});

test('relay.no_port: whoever comes in by the socket waits for no look at the ports of this Mac', async (t) => {
  const x = lab(t, { ports: { ...NONE_HELD, ready: () => new Promise(() => undefined) } });
  assert.equal((await x.proxy.issueToMachine({ space: 'personal' })).id, 'egr_1');
});

test('machine.ports: every public name on the two ports of the web, and no other port', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example', 'github.com');
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const status = async (to: string): Promise<number> => (await tunnel(t, x.socket, mac, to)).status;
  for (const to of ['site.example:443', 'site.example:80', 'github.com:443'])
    assert.equal(await status(to), 200, to);
  for (const to of ['site.example:22', 'site.example:25', 'site.example:8443', 'site.example:5900'])
    assert.equal(await status(to), 403, to);
  assert.deepEqual([x.lines().at(-1)?.['client'], x.lines().at(-1)?.['reason']], ['machine', 'port']);
  // By its number a bank could not be told from any other place.
  assert.equal(await status(`${PUBLIC.a}:443`), 403);
  assert.equal(x.lines().at(-1)?.['reason'], 'no_name');
});

test('machine.private: nothing of this Mac, of its network or of the home', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example');
  x.net.near = [{ address: '45.21.0.9', prefix: 24 }];
  x.net.names.set('router.example', ['192.168.1.1']).set('near.example', ['45.21.0.1']);
  x.net.names.set('home.example', [PUBLIC.b]);
  x.net.home = () => Promise.resolve([PUBLIC.b]);
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const before = x.net.opened.length;
  for (const host of [
    ...['127.0.0.1', 'localhost', '[::1]', '0x7f.1', '192.168.1.1', '169.254.169.254', '10.0.0.1'],
    ...['router.example', 'near.example', 'home.example', PUBLIC.b, '100.100.100.100', 'printer.local'],
  ])
    assert.equal((await tunnel(t, x.socket, mac, `${host}:80`)).status, 403, host);
  assert.equal(x.net.opened.length, before, 'nobody was called');
});

test('machine.private: what a name answers is looked at for each connection, of both kinds of address', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example');
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const status = async (to: string): Promise<number> => (await tunnel(t, x.socket, mac, to)).status;
  x.net.near = [{ address: '2600:1700:aaaa:9a00::5', prefix: 64 }];
  x.net.names.set('turns.example', (n) => (n === 1 ? [PUBLIC.a] : ['192.168.1.1']));
  assert.equal(await status('turns.example:443'), 200);
  assert.equal(await status('turns.example:443'), 403, 'it answers otherwise the second time');
  const before = x.net.opened.length;
  for (const answers of [
    ...[['::1'], ['fe80::1'], ['fd00::1'], ['::ffff:192.168.1.1'], ['64:ff9b::c0a8:101']],
    ...[['2600:1700:aaaa:9a77::1'], [PUBLIC.a, '10.0.0.5'], [PUBLIC.a, '::1']],
  ]) {
    x.net.names.set('six.example', answers);
    assert.equal(await status('six.example:443'), 403, answers.join());
  }
  assert.equal(x.net.opened.length, before, 'nobody was called');
});

test('machine.private: a site that sends it on to the home is not followed, and the next request is refused', async (t) => {
  const x = lab(t);
  const there = await listener(t, (s) => {
    s.once('data', () =>
      s.end('HTTP/1.1 302 Found\r\nLocation: http://192.168.1.1/\r\nContent-Length: 0\r\n\r\n'),
    );
  });
  x.net.names.set('site.example', [PUBLIC.a]);
  x.net.places.set(PUBLIC.a, there.port);
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const get = async (url: string): Promise<string> => {
    const s = connect({ path: x.socket });
    t.after(() => s.destroy());
    const login = Buffer.from(`${mac.username}:${mac.password}`).toString('base64');
    s.write(`GET ${url} HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
    return String((await once(s, 'data'))[0]);
  };
  assert.match(await get('http://site.example/'), /^HTTP\/1\.1 302 [^]*location: http:\/\/192\.168\.1\.1\//i);
  assert.deepEqual(x.net.opened, [`${PUBLIC.a}:80`], 'the proxy followed nothing');
  assert.match(await get('http://192.168.1.1/'), /^HTTP\/1\.1 403 /);
  assert.equal(x.net.opened.length, 1);
});

/**
 * The look-ups of names as Node does them: two at a time for the whole daemon, and one that never answers keeps its place.
 * `end` answers for the oldest one that hangs.
 */
function twoAtOnce(x: ReturnType<typeof lab>) {
  const [asked, hung, queue] = [[] as string[], [] as (() => void)[], [] as (() => void)[]];
  let busy = 0;
  const next = (): void => {
    if (busy < 2) queue.shift()?.();
  };
  const free = (): void => {
    busy -= 1;
    next();
  };
  x.net.resolve = (host) =>
    new Promise((resolve) => {
      queue.push(() => {
        busy += 1;
        asked.push(host);
        const answer = (): void => {
          resolve([PUBLIC.a]);
          free();
        };
        if (host.endsWith('.slow.example')) hung.push(answer);
        else answer();
      });
      next();
    });
  return { asked, end: () => hung.shift()?.() };
}
/** Asks for tunnels to `n` names of which nobody ever hears. Gives each status, and 0 for one that was cut. */
function asksForSlow(t: TestContext, x: ReturnType<typeof lab>, who: Login, n: number): Promise<number>[] {
  const login = Buffer.from(`${who.username}:${who.password}`).toString('base64');
  return Array.from({ length: n }, async (_, i) => {
    const s = connect({ path: x.socket });
    t.after(() => s.destroy());
    s.on('error', () => undefined);
    s.write(
      `CONNECT n${i}.slow.example:443 HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${login}\r\n\r\n`,
    );
    const [first] = (await Promise.race([once(s, 'data'), once(s, 'close')])) as [Buffer | boolean];
    return Buffer.isBuffer(first) ? Number(first.toString('latin1').split(' ')[1]) : 0;
  });
}
const FETCH = { client: 'fetch', credentialId: 'fetch' } as const;

test('machine.names: names that never answer hold up those of the bot’s Mac, and nobody else’s', async (t) => {
  const x = lab(t);
  await site(t, x);
  const names = twoAtOnce(x);
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const slow = asksForSlow(t, x, mac, 20);
  await until('the first is looked up', () => names.asked.length === 1);
  const chrome = await x.proxy.issue({ client: 'chrome' });
  const others: string[] = [];
  void tunnel(t, chrome.port, chrome, 'site.example:443').then(({ status }) =>
    others.push(`chrome ${status}`),
  );
  void x.dialer.connect('other.example', 443, FETCH).then((s) => {
    s.destroy();
    others.push('fetch');
  });
  await until('Chrome and a fetch have their names', () => others.length === 2);
  assert.deepEqual(others.sort(), ['chrome 200', 'fetch']);
  assert.equal(names.asked.length, 3);
  // Nobody waits longer than ten seconds, and who has gone is not looked up any more.
  await until('they wait', () => x.clock.waiting === 20);
  await x.clock.advance(10_000);
  assert.deepEqual([...new Set(await Promise.all(slow))], [504]);
  names.end();
  assert.equal((await tunnel(t, x.socket, mac, 'site.example:443')).status, 200);
  assert.deepEqual(names.asked.slice(3), ['site.example']);
});

test('machine.names: at a Pause, and when the credential is taken back, whoever waits is not looked up any more', async (t) => {
  for (const end of ['pause', 'dialer', 'revoke'] as const) {
    const x = lab(t);
    await site(t, x);
    const names = twoAtOnce(x);
    const mac = await x.proxy.issueToMachine({ space: 'work' });
    const slow = asksForSlow(t, x, mac, 5);
    await until('they wait', () => x.clock.waiting === 5 && names.asked.length === 1);
    if (end === 'revoke') x.proxy.revoke(mac.id);
    else {
      x.s.paused = true;
      // A pause does both. The dialer alone is enough.
      if (end === 'pause') x.proxy.cutAll();
      x.dialer.closeAll();
    }
    if (end === 'dialer') await until('four are refused', () => x.clock.waiting === 1);
    else await Promise.all(slow);
    names.end();
    await until('all are over', () => x.clock.waiting === 0);
    x.s.paused = false;
    const next = await x.proxy.issueToMachine({ space: 'work' });
    assert.equal((await tunnel(t, x.socket, next, 'site.example:443')).status, 200);
    assert.equal(names.asked.length, 2, end);
    assert.equal(names.asked.at(-1), 'site.example', end);
  }
});

test('credential.ends: taken back it ends what is open, and the door closes behind the last one', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example');
  const mac = await x.proxy.issueToMachine({ space: 'work' });
  const chrome = await x.proxy.issue({ client: 'chrome' });
  const { s } = await tunnel(t, x.socket, mac, 'site.example:443');
  const own = await tunnel(t, chrome.port, chrome, 'site.example:443');
  const cut = once(s, 'close');
  x.proxy.revoke(mac.id);
  // A guest that wakes at once gets a door of its own, and closing the old one does not take it away.
  const next = await x.proxy.issueToMachine({ space: 'work' });
  await cut;
  assert.equal((await tunnel(t, x.socket, mac, 'site.example:443')).status, 407);
  assert.equal((await tunnel(t, x.socket, next, 'site.example:443')).status, 200);
  x.proxy.revoke(next.id);
  await new Promise((done) => setImmediate(done));
  assert.equal(existsSync(x.socket), false);
  assert.ok(x.proxy.isOpen('port'), 'the browser keeps its way');
  own.s.write('still');
  assert.equal(String((await once(own.s, 'data'))[0]), 'still');
  x.s.paused = true;
  await assert.rejects(x.proxy.issueToMachine({ space: 'work' }), codeIs('paused'));
});

test('machine.kept_places: a refused name is told and logged once, and never to the browser on the host', async (t) => {
  const x = lab(t);
  await site(t, x, 'bank.example', 'site.example');
  const told: string[] = [];
  const mac = await x.proxy.issueToMachine({
    space: 'work',
    keeps: { has: (host) => host === 'bank.example', refused: (host) => void told.push(host) },
  });
  for (let i = 0; i < 3; i++) assert.equal((await tunnel(t, x.socket, mac, 'BANK.example:443')).status, 403);
  assert.equal((await tunnel(t, x.socket, mac, 'site.example:443')).status, 200);
  assert.deepEqual(told, ['bank.example']);
  assert.deepEqual(
    x.lines().flatMap((l) => (l['reason'] === 'kept_place' ? [[l['client'], l['host']]] : [])),
    [['machine', 'bank.example']],
  );
  const chrome = await x.proxy.issue({ client: 'chrome' });
  assert.equal((await tunnel(t, chrome.port, chrome, 'bank.example:443')).status, 200);
});

test('machine.kept_places: no spelling of a kept name gets through, and made-up ones do not fill the log', async (t) => {
  const x = lab(t);
  await site(t, x, 'bank.example', 'bank.example.', 'bank.example..');
  const told: string[] = [];
  const mac = await x.proxy.issueToMachine({
    space: 'work',
    keeps: {
      has: (host) => host === 'bank.example' || host.endsWith('.bank.example'),
      refused: (host) => void told.push(host),
    },
  });
  const status = async (to: string): Promise<number> => (await tunnel(t, x.socket, mac, to)).status;
  for (const name of ['bank.example.', 'bank.example..', 'bank.example...', 'Bank.Example.'])
    assert.equal(await status(`${name}:443`), 403, name);
  assert.equal(x.net.opened.length, 0, 'nobody was called');
  for (let i = 0; i < 510; i++) assert.equal(await status(`n${i}.bank.example:443`), 403);
  assert.equal(told.length, 500);
  assert.equal(x.lines().filter((l) => l['reason'] === 'kept_place').length, 500);
});

test('pace.held: too much cuts what is open, stands in the log once, and lasts over the next credential', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example', 'other.example', 'bank.example');
  let word: PaceWord = 'goes';
  const seen: (string | number)[] = [];
  const pace = {
    tries: (host: string): PaceWord => {
      seen.push(host);
      return word;
    },
    sent: (bytes: number): PaceWord => {
      seen.push(bytes);
      return word;
    },
  };
  const keeps = { has: (host: string) => host === 'bank.example', refused: () => undefined };
  const mac = await x.proxy.issueToMachine({ space: 'work', keeps, pace });
  const status = async (who: Login, to: string): Promise<number> =>
    (await tunnel(t, x.socket, who, to)).status;
  const reasons = (): unknown[] => x.lines().flatMap((l) => (l['reason'] === undefined ? [] : [l['reason']]));
  const { s } = await tunnel(t, x.socket, mac, 'site.example:443');
  s.write('ping');
  await once(s, 'data');
  assert.deepEqual(seen, ['site.example', 4]);
  // A bank that is refused counts too: each try costs a look at the owner's list.
  assert.equal(await status(mac, 'bank.example:443'), 403);
  assert.deepEqual(seen, ['site.example', 4, 'bank.example']);

  word = 'over';
  const cut = once(s, 'close');
  s.write('pong');
  await cut;
  word = 'held';
  assert.equal(await status(mac, 'other.example:443'), 403);
  assert.deepEqual(reasons(), ['kept_place', 'pace']);
  assert.deepEqual(x.net.opened, [`${PUBLIC.a}:443`], 'nobody was called after it');
  x.proxy.revoke(mac.id);
  const next = await x.proxy.issueToMachine({ space: 'work', keeps, pace });
  assert.equal(await status(next, 'other.example:443'), 403);
  // The browser on this host is counted by nobody.
  const chrome = await x.proxy.issue({ client: 'chrome' });
  assert.equal((await tunnel(t, chrome.port, chrome, 'other.example:443')).status, 200);
  word = 'goes';
  assert.equal(await status(next, 'other.example:443'), 200);
});

test('pace.held: every request with a good credential counts, whatever becomes of it', async (t) => {
  const x = lab(t);
  const [seen, asked] = [[] as string[], [] as string[]];
  let word: PaceWord = 'goes';
  const pace = {
    tries: (host: string): PaceWord => {
      seen.push(host);
      return word;
    },
    sent: (): PaceWord => 'goes',
  };
  const keeps = { has: (host: string) => asked.push(host) > 0, refused: () => undefined };
  const mac = await x.proxy.issueToMachine({ space: 'work', keeps, pace });
  const say = async (line: string, who: Login = mac): Promise<number> => {
    const s = connect({ path: x.socket });
    t.after(() => s.destroy());
    const login = Buffer.from(`${who.username}:${who.password}`).toString('base64');
    s.write(`${line} HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
    return Number(String((await once(s, 'data'))[0]).split(' ')[1]);
  };
  const lines = [
    ...['CONNECT bank.example:443', 'CONNECT bank.example', `GET http://${PRIME_HOST}/`, 'GET /no-address'],
    ...['GET ftp://bank.example/', 'GET http://bank.example/'],
  ];
  const all = async (): Promise<number[]> => {
    const said: number[] = [];
    for (const line of lines) said.push(await say(line));
    return said;
  };
  assert.deepEqual(await all(), [403, 400, 200, 400, 400, 403]);
  assert.deepEqual(seen, ['bank.example', '', PRIME_HOST, '', 'bank.example', 'bank.example']);
  assert.deepEqual(asked, ['bank.example', 'bank.example']);
  assert.equal(await say(lines[0] ?? '', { ...mac, password: 'wrong' }), 407);
  assert.equal(seen.length, 6, 'who has no credential counts for nobody');
  // While it is held nothing is done for any of them. The page of the reserved name goes nowhere and is there.
  word = 'held';
  assert.deepEqual(await all(), [403, 403, 200, 403, 403, 403]);
  assert.equal(await say(`CONNECT ${PRIME_HOST}:443`), 403);
  assert.deepEqual([asked.length, x.net.asked], [2, []]);
});

test('pace.sent: without encryption the address and the lines of a request count as much as its body', async (t) => {
  const x = lab(t);
  const got: Buffer[] = [];
  const there = await listener(t, (s) => {
    s.on('data', (b: Buffer) => {
      got.push(b);
      if (Buffer.concat(got).includes('the end'))
        s.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
  });
  x.net.names.set('site.example', [PUBLIC.a]);
  x.net.places.set(PUBLIC.a, there.port);
  let [all, word]: [number, PaceWord] = [0, 'goes'];
  const pace = {
    tries: (): PaceWord => 'goes',
    sent: (bytes: number): PaceWord => {
      all += bytes;
      return word;
    },
  };
  const mac = await x.proxy.issueToMachine({ space: 'work', pace });
  const login = Buffer.from(`${mac.username}:${mac.password}`).toString('base64');
  const ask = (method: string, body = ''): Socket => {
    const s = connect({ path: x.socket });
    t.after(() => s.destroy());
    s.on('error', () => undefined);
    s.write(
      `${method} http://site.example/${'p'.repeat(3000)} HTTP/1.1\r\nHost: x\r\nX-More: ${'m'.repeat(5000)}\r\n` +
        `Proxy-Authorization: Basic ${login}\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
    );
    return s;
  };
  const answer = String((await once(ask('POST', `${'b'.repeat(2000)}the end`), 'data'))[0]);
  assert.match(answer, /^HTTP\/1\.1 200 /);
  await until('every byte was counted', () => all === Buffer.concat(got).length);
  assert.ok(all > 10_000, `${all} bytes`);
  // One without a body can be too much by its address alone.
  word = 'over';
  await once(ask('GET'), 'close');
  assert.equal(x.lines().filter((l) => l['reason'] === 'pace').length, 1);
});

test('pace.held: the try that is too much is cut with the others', async (t) => {
  const x = lab(t);
  await site(t, x, 'site.example');
  const words: PaceWord[] = ['goes', 'over'];
  const pace = { tries: () => words.shift() ?? 'held', sent: (): PaceWord => 'goes' };
  const mac = await x.proxy.issueToMachine({ space: 'work', pace });
  const { s } = await tunnel(t, x.socket, mac, 'site.example:443');
  const cut = once(s, 'close');
  const login = Buffer.from(`${mac.username}:${mac.password}`).toString('base64');
  const late = connect({ path: x.socket });
  late.on('error', () => undefined);
  late.write(`CONNECT site.example:443 HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
  await Promise.all([cut, once(late, 'close')]);
  assert.equal(x.net.opened.length, 1);
  assert.equal(x.lines().at(-1)?.['reason'], 'pace');
});
