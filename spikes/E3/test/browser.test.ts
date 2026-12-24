import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { Fixtures, ROUTES, SITE, hostilePage } from '../src/fixtures.ts';
import { SECURE_FIXTURES, checkSignature, launch, type Running } from '../src/launch.ts';
import { Listener } from '../src/listener.ts';
import { decode } from '../src/png.ts';
import { TestProxy } from '../src/proxy.ts';
import { Refs, StaleReference, refOf } from '../src/refs.ts';
import { faults, socketsOf } from '../src/sockets.ts';
import { sleep } from '../src/sys.ts';

// The real Chrome with new profiles in a folder that goes at the end.
const fx = new Fixtures();
const open: Running[] = [];
let proxy: TestProxy;
let dir = '';
before(async () => {
  dir = await mkdtemp(`${tmpdir()}/e3-`);
  await fx.start();
  proxy = new TestProxy(fx.names());
  await proxy.start();
});
after(async () => {
  for (const c of open) await c.close();
  await proxy.stop();
  fx.stop();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
const start = async (name: string, extra: string[] = []): Promise<Running> => {
  const c = await launch({ profile: `${dir}/${name}`, proxy, credential: proxy.issue(name), extra: [SECURE_FIXTURES, ...extra] });
  open.push(c);
  return c;
};
const socketFaults = async (c: Running): Promise<string[]> => faults(await socketsOf((await c.processes()).map((p) => p.pid)), proxy.port);

test('signature: the installed Chrome passes and another program does not', async () => {
  await checkSignature();
  await assert.rejects(checkSignature('/System/Applications/Calculator.app'));
});
test('refs.stale: an old reference fails and changes nothing', async () => {
  const c = await start('refs');
  assert.deepEqual(await socketFaults(c), []);
  const page = c.context.pages()[0]!;
  const refs = new Refs(page);
  await page.goto(`${SITE}/change`);
  const one = await refs.snapshot();
  const old = refOf(one.text, 'button', 'Delete the old thing');
  await page.evaluate('swap()');
  const click = (id: string, ref: string): Promise<void> => refs.act(id, ref, (l) => l.click({ timeout: 2000 }));
  await assert.rejects(click(one.id, old), StaleReference);
  const two = await refs.snapshot();
  const now = refOf(two.text, 'button', 'Pay the new thing');
  await assert.rejects(click(one.id, now), StaleReference);
  assert.deepEqual(await page.evaluate('hits'), []);
  await click(two.id, now);
  assert.deepEqual(await page.evaluate('hits'), ['new']);
  await page.goto(`${SITE}/change2`);
  await assert.rejects(click(two.id, now), StaleReference);
  assert.deepEqual(fx.hits, []);
});
test('a screenshot is decoded as it was painted', async () => {
  const page = open[0]!.context.pages()[0]!;
  await page.goto(`${SITE}/text`);
  await page.evaluate(`mark('rgb(12,200,99)')`);
  assert.deepEqual(decode(await page.screenshot()).at(10, 10), [12, 200, 99]);
});
test('sockets.finds: a planted debugging port is noticed', async () => {
  const planted = await start('planted', ['--remote-debugging-port=0']);
  await sleep(1000);
  assert.match((await socketFaults(planted)).join(), /listens on 127\.0\.0\.1:/);
});
test('listener.sees: a direct request by TCP and by UDP is counted', async () => {
  const l = new Listener();
  await l.start(['x', 'y']);
  await promisify(execFile)('/usr/bin/curl', ['-s', '-m', '5', `http://127.0.0.1:${l.ports['x']}/x`]);
  const s = createSocket('udp4');
  await new Promise((ok) => s.send('hi', l.ports['y']!, '127.0.0.1', ok));
  s.close();
  await sleep(200);
  assert.equal(l.hits['x']!.tcp, 1);
  assert.ok(l.hits['y']!.udp >= 1);
  l.stop();
});
test('the hostile page names every route', () => {
  const { page, worker } = hostilePage(Object.fromEntries(ROUTES.map((r, i) => [r, 40000 + i])), SITE);
  for (const [i, r] of ROUTES.entries()) assert.ok((page + worker).includes(String(40000 + i)) || r === 'redirect', r);
});
