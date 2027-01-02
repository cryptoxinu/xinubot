import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { firstWord } from '../../src/web/egress/home-address.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { blockedPorts } from '../support/blocked-ports.ts';
import { until } from '../support/engine-start.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
import { FakeNetwork, PUBLIC, listener, scratch } from '../support/fake-network.ts';
import { codeIs } from '../support/temp-store.ts';

function lab(t: TestContext) {
  const path = join(scratch(t), 'egress.jsonl');
  const [net, clock] = [new FakeNetwork(), new FakeClock()];
  const s = { paused: false, room: () => undefined as void };
  const log = new EgressLog({ path, clock, room: () => s.room() });
  t.after(() => log.close());
  const dialer = new Dialer({ net, clock, log, paused: () => s.paused });
  t.after(() => dialer.closeAll());
  const lines = (): Record<string, unknown>[] =>
    readFileSync(path, 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { net, clock, log, dialer, lines, path, s };
}
const FETCH = { client: 'fetch', credentialId: 'fetch' } as const;

test('dialer.rebinding', async (t) => {
  const x = lab(t);
  const secret = await listener(t);
  x.net.places.set('127.0.0.1', secret.port).set('10.0.0.5', secret.port);
  const site = await listener(t);
  x.net.places.set(PUBLIC.a, site.port);

  // The name is public when it is checked, and from then on private. It is asked once, and what was checked is used.
  x.net.names.set('turns.example', (n) => (n === 1 ? [PUBLIC.a] : ['127.0.0.1']));
  const s = await x.dialer.connect('turns.example', 443, FETCH);
  assert.deepEqual(x.net.asked, ['turns.example']);
  assert.deepEqual(x.net.opened, [`${PUBLIC.a}:443`]);
  s.destroy();
  // The next connection asks again and is refused.
  await assert.rejects(x.dialer.connect('turns.example', 443, FETCH), codeIs('policy_blocked'));

  // One private answer among public ones refuses the name, wherever it stands.
  for (const answers of [
    [PUBLIC.a, '10.0.0.5'],
    ['10.0.0.5', PUBLIC.a],
    [PUBLIC.a, '::ffff:127.0.0.1'],
    [PUBLIC.a, 'fe80::1%en0'],
  ]) {
    x.net.names.set('mixed.example', answers);
    await assert.rejects(x.dialer.connect('mixed.example', 443, FETCH), codeIs('policy_blocked'));
  }
  // An address of this Mac's own network, which looks public.
  x.net.near = [{ address: '45.20.0.77', prefix: 24 }];
  x.net.names.set('near.example', ['45.20.0.77']);
  await assert.rejects(x.dialer.connect('near.example', 443, FETCH), codeIs('policy_blocked'));
  const { host, reason } = x.lines().at(-1) ?? {};
  assert.deepEqual([host, reason], ['near.example', 'own_network']);
  assert.equal(secret.got(), 0);
  assert.equal(x.net.opened.length, 1);
});

test('dialer.never_asked', async (t) => {
  const x = lab(t);
  const hosts = ['localhost', '127.1', 'printer.local', '169.254.169.254', '[::1]', 'a b'];
  const ports = [0, -1, 70_000, 1.5];
  for (const host of hosts)
    await assert.rejects(x.dialer.connect(host, 443, FETCH), codeIs('policy_blocked'), host);
  for (const port of ports)
    await assert.rejects(x.dialer.connect('site.example', port, FETCH), codeIs('policy_blocked'));
  assert.deepEqual([x.net.asked, x.net.opened], [[], []]);
  // Each of them has its line in the log.
  assert.deepEqual(
    x.lines().map((l) => l['decision']),
    [...hosts, ...ports].map(() => 'refuse'),
  );
  await assert.rejects(x.dialer.connect('nowhere.example', 443, FETCH), codeIs('tool_failed'));
  assert.equal(x.lines().at(-1)?.['reason'], 'unknown_name');
});

test('dialer.local_endpoint', async (t) => {
  const x = lab(t);
  const model = await listener(t);
  x.net.places.set('127.0.0.1:11434', model.port);
  const localEndpoint = { host: 'localhost', port: 11_434 };
  const child = { client: 'child', credentialId: 'c', localEndpoint } as const;
  (await x.dialer.connect('localhost', 11_434, child)).destroy();
  assert.equal(x.net.opened.length, 1);
  // Another port, another spelling, an address elsewhere in the house, and a client that never gets it.
  await assert.rejects(x.dialer.connect('localhost', 11_435, child), codeIs('policy_blocked'));
  await assert.rejects(x.dialer.connect('127.0.0.1', 11_434, child), codeIs('policy_blocked'));
  const near = { ...child, localEndpoint: { host: '192.168.1.5', port: 80 } };
  await assert.rejects(x.dialer.connect('192.168.1.5', 80, near), codeIs('policy_blocked'));
  for (const client of ['chrome', 'fetch'] as const)
    await assert.rejects(
      x.dialer.connect('localhost', 11_434, { ...child, client }),
      codeIs('policy_blocked'),
    );
  assert.equal(x.net.opened.length, 1);
});

test('dialer.local_line: a model of this Mac is reached where the numbers of the system are blocked, and a pause cuts it', async (t) => {
  const x = lab(t);
  const model = await listener(t, (s) => s.write('the first words'));
  x.net.places.set('127.0.0.1:11434', model.port);
  const endpoint = { host: '127.0.0.1', port: 11_434 };
  const child = { client: 'child', credentialId: 'c', localEndpoint: endpoint } as const;
  let all = false;
  const blocked = blockedPorts(t, (n) => all || n === null);
  const s = await x.dialer.connect('127.0.0.1', 11_434, child);
  await once(s, 'data');
  // One that does not stand yet goes too, and does not come up after the pause.
  all = true;
  const making = assert.rejects(x.dialer.connect('127.0.0.1', 11_434, child), codeIs('tool_failed'));
  await until('it is on its way', () => blocked.hung.length === 1);
  const closed = once(s, 'close');
  x.dialer.closeAll();
  await Promise.all([closed, making]);
  assert.deepEqual([blocked.hung.map((h) => h.destroyed), model.got()], [[true], 1]);
  await until('its line is filled in', () => x.lines()[0]?.['bytesIn'] === 15);
  assert.equal(x.clock.waiting, 0);
});

test('dialer.time_and_next_address', async (t) => {
  const x = lab(t);
  const site = await listener(t);
  // The first address refuses, the second answers.
  x.net.places.set(PUBLIC.b, site.port);
  x.net.names.set('two.example', [PUBLIC.a, PUBLIC.b]);
  (await x.dialer.connect('two.example', 443, FETCH)).destroy();
  assert.deepEqual(x.net.opened, [`${PUBLIC.a}:443`, `${PUBLIC.b}:443`]);

  // A name that never gets an answer ends after ten seconds.
  x.net.resolve = () => new Promise(() => undefined);
  const slow = assert.rejects(x.dialer.connect('slow.example', 443, FETCH), codeIs('timeout'));
  await x.clock.advance(10_000);
  await slow;
  const stop = new AbortController();
  const stopped = assert.rejects(x.dialer.connect('slow.example', 443, { ...FETCH, signal: stop.signal }));
  stop.abort();
  await stopped;
  assert.equal(x.clock.waiting, 0);
});

test('dialer.stopped: one that was stopped before it began leaves no fault that nobody takes', async (t) => {
  const x = lab(t);
  const signal = AbortSignal.abort();
  await assert.rejects(x.dialer.connect('nowhere.example', 443, { ...FETCH, signal }), codeIs('timeout'));
  // An unhandled rejection would end this process.
  await settle();
  assert.equal(x.net.opened.length, 0);
});

test('dialer.pause', async (t) => {
  const x = lab(t);
  const site = await listener(t);
  x.net.places.set(PUBLIC.a, site.port);
  x.net.names.set('site.example', [PUBLIC.a]);
  const open = await x.dialer.connect('site.example', 443, FETCH);
  open.on('error', () => undefined);
  // One is still looking for its name when the pause comes.
  const name = Promise.withResolvers<string[]>();
  x.net.resolve = () => name.promise;
  const begun = assert.rejects(x.dialer.connect('site.example', 443, FETCH), codeIs('paused'));
  await settle();
  x.s.paused = true;
  const closed = once(open, 'close');
  x.dialer.closeAll();
  await closed;
  name.resolve([PUBLIC.a]);
  await begun;
  await assert.rejects(x.dialer.connect('site.example', 443, FETCH), codeIs('paused'));
  assert.equal(x.net.opened.length, 1);
});

const CHROME = { client: 'chrome', credentialId: 'chrome' } as const;

/** By which address the internet sees the home is asked of a program that answers when a test says so. */
async function homeLab(t: TestContext) {
  const x = lab(t);
  const site = await listener(t);
  x.net.places.set(PUBLIC.a, site.port).set(PUBLIC.b, site.port).set(PUBLIC.c, site.port);
  x.net.near = [{ address: '192.168.1.5', prefix: 24 }];
  const looks: PromiseWithResolvers<string[]>[] = [];
  x.net.home = () => {
    const look = Promise.withResolvers<string[]>();
    looks.push(look);
    return look.promise;
  };
  const goes = async (to: string): Promise<void> => {
    (await x.dialer.connect(to, 443, CHROME)).destroy();
  };
  /** The first look has said that the home is `PUBLIC.b`. */
  const known = async (): Promise<void> => {
    const first = goes(PUBLIC.a);
    looks[0]?.resolve([PUBLIC.b]);
    await first;
  };
  return { ...x, looks, goes, known };
}

test('dialer.home_look: whoever waits for it has its own ten seconds, and can be stopped', async (t) => {
  const x = await homeLab(t);
  const late = assert.rejects(x.goes(PUBLIC.a), codeIs('timeout'));
  const stop = new AbortController();
  const stopped = assert.rejects(x.dialer.connect(PUBLIC.a, 443, { ...CHROME, signal: stop.signal }));
  stop.abort();
  await stopped;
  // Who may reach only a list of names does not ask for it.
  (await x.dialer.connect(PUBLIC.a, 443, FETCH)).destroy();
  await x.clock.advance(5_000);
  const second = x.goes(PUBLIC.a);
  await x.clock.advance(5_000);
  await late;
  // It is over for all of them after ten seconds, and one look was enough.
  await second;
  assert.equal(await x.dialer.knowsHome(), false);
  assert.equal(x.looks.length, 1);
  assert.equal(x.net.opened.length, 2);
  await until('no timer is left', () => x.clock.waiting === 0);
});

test('dialer.home_look: the last answer counts while it is asked for anew', async (t) => {
  const x = await homeLab(t);
  await x.known();
  await x.clock.advance(11 * 60_000);
  await Promise.all([x.goes(PUBLIC.a), x.goes(PUBLIC.a), x.goes(PUBLIC.c)]);
  await assert.rejects(x.goes(PUBLIC.b), codeIs('policy_blocked'));
  assert.equal(x.looks.length, 2, 'they share one look');
  x.looks[1]?.resolve([PUBLIC.c]);
  await settle();
  await x.goes(PUBLIC.b);
  await assert.rejects(x.goes(PUBLIC.c), codeIs('policy_blocked'));
  // A look that never ends takes nothing away.
  await x.clock.advance(11 * 60_000);
  await x.goes(PUBLIC.a);
  await x.clock.advance(10_000);
  assert.equal(await x.dialer.knowsHome(), false);
  await assert.rejects(x.goes(PUBLIC.c), codeIs('policy_blocked'));
});

test('dialer.home_look: in another network, and after a long time, nothing goes out before it is known', async (t) => {
  const x = await homeLab(t);
  await x.known();
  const before = x.net.opened.length;
  x.net.near = [{ address: '10.0.0.5', prefix: 24 }];
  const [site, home] = [x.goes(PUBLIC.a), assert.rejects(x.goes(PUBLIC.c), codeIs('policy_blocked'))];
  await settle();
  assert.equal(x.net.opened.length, before, 'the old answer says nothing here');
  // It moves on before anybody has answered. What was said of the network between counts for nobody.
  x.net.near = [{ address: '45.22.0.5', prefix: 24 }];
  x.looks[1]?.resolve([PUBLIC.b]);
  await settle();
  assert.equal(x.net.opened.length, before);
  x.looks[2]?.resolve([PUBLIC.c]);
  await Promise.all([site, home]);
  assert.equal(x.net.opened.length, before + 1);
  // It may have slept and stand somewhere else under the same address.
  await x.clock.advance(61 * 60_000);
  const later = x.goes(PUBLIC.a);
  await settle();
  assert.equal(x.net.opened.length, before + 1);
  x.looks[3]?.resolve([PUBLIC.c]);
  await later;
});

test('dialer.moved: the network that this Mac came into meanwhile is refused', async (t) => {
  const x = await homeLab(t);
  const inside = [{ address: '45.20.0.77', prefix: 24 }];
  // While it waited for the address of the home.
  const waited = assert.rejects(x.goes(PUBLIC.a), codeIs('policy_blocked'));
  x.net.near = inside;
  x.looks[0]?.resolve(['45.21.0.1']);
  await settle();
  x.looks[1]?.resolve(['45.21.0.1']);
  await waited;
  // While its name was looked up.
  x.net.near = [];
  const name = Promise.withResolvers<string[]>();
  x.net.resolve = () => name.promise;
  const named = assert.rejects(x.dialer.connect('site.example', 443, FETCH), codeIs('policy_blocked'));
  await settle();
  x.net.near = inside;
  name.resolve([PUBLIC.a]);
  await named;
  assert.equal(x.net.opened.length, 0);
});

test('dialer.home_look: programs that hang share one time', async (t) => {
  const folder = scratch(t);
  const program = (name: string, does: string): string => {
    const path = join(folder, name);
    writeFileSync(path, `#!/bin/sh\n${does}\n`, { mode: 0o700 });
    return path;
  };
  const hangs = program('hangs', 'exec sleep 60');
  const speaks = program('speaks', `echo "$1"; echo x >> '${join(folder, 'asked')}'`);
  assert.equal(await firstWord(systemClock, [join(folder, 'none'), speaks], ['one'], 30_000), 'one\n');
  assert.equal(await firstWord(systemClock, [hangs, speaks, speaks], ['two'], 50), '');
  assert.equal(readFileSync(join(folder, 'asked'), 'utf8'), 'x\n');
});

test('egress.log', async (t) => {
  const x = lab(t);
  const site = await listener(t, (s) => s.on('data', () => s.end('four')));
  x.net.places.set(PUBLIC.a, site.port);
  x.net.names.set('site.example', [PUBLIC.a]);
  const asker = { client: 'child', credentialId: 'egr_1', runId: 'run_1', source: 'forecast' } as const;
  const s = await x.dialer.connect('SITE.example.', 443, asker);
  // The line stands before anything is sent.
  assert.equal(x.lines().length, 1);
  await x.clock.advance(250);
  s.resume().write('hello!');
  await once(s, 'close');
  await until('its line is filled in', () => x.lines()[0]?.['bytesIn'] === 4);
  assert.deepEqual(x.lines(), [
    {
      ...{
        at: 1_800_000_000_000,
        client: 'child',
        credentialId: 'egr_1',
        runId: 'run_1',
        source: 'forecast',
      },
      ...{ host: 'site.example', port: 443, address: PUBLIC.a, decision: 'allow' },
      ...{ bytesIn: 4, bytesOut: 6, ms: 250 },
    },
  ]);
  assert.equal(statSync(x.path).mode & 0o777, 0o600);

  // Without a line there is no connection.
  x.s.room = () => {
    throw Object.assign(new Error('full'), { code: 'disk_low' });
  };
  await assert.rejects(x.dialer.connect('site.example', 443, asker), codeIs('disk_low'));
  assert.equal(x.net.opened.length, 1);
});

test('egress.log_retention', async (t) => {
  const [clock, path] = [new FakeClock(), join(scratch(t), 'egress.jsonl')];
  const log = new EgressLog({ path, clock, room: () => undefined, keptBytes: 4_000 });
  t.after(() => log.close());
  const attempt = { client: 'fetch', credentialId: 'fetch', port: 443 } as const;
  const hosts = (): string[] =>
    readFileSync(path, 'utf8')
      .trimEnd()
      .split('\n')
      .map((l) => (JSON.parse(l) as { host: string }).host);
  const old = log.open({ ...attempt, host: 'old.example' });
  await clock.advance(6 * 24 * 3_600_000);
  const open = log.open({ ...attempt, host: 'open.example' });
  await clock.advance(2 * 24 * 3_600_000);
  log.prune();
  assert.deepEqual(hosts(), ['open.example']);
  // What is still open finds its line at its new place, and one that is gone writes over nobody's.
  old.end({ bytesIn: 9, bytesOut: 9 });
  open.end({ bytesIn: 7, bytesOut: 8 });
  const [line] = readFileSync(path, 'utf8').split('\n');
  assert.equal((JSON.parse(line ?? '') as { bytesIn: number }).bytesIn, 7);
  for (let i = 0; i < 60; i++) log.refuse({ ...attempt, host: `n${i}.example` }, 'private_address');
  assert.ok(statSync(path).size <= 4_300);
  assert.equal(hosts().at(-1), 'n59.example');
  assert.ok(!hosts().includes('n0.example'));
  // A new process goes on behind what is there.
  log.close();
  const next = new EgressLog({ path, clock, room: () => undefined });
  next.refuse({ ...attempt, host: 'next.example' }, 'private_address');
  next.close();
  assert.deepEqual(hosts().slice(-2), ['n59.example', 'next.example']);
});
