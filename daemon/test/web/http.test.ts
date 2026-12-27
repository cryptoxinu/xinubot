import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { type Ask, Http } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { PUBLIC, scratch } from '../support/fake-network.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { strays } from '../support/no-network.ts';

async function lab(t: TestContext) {
  const dated: { host: string; date: string | undefined; askedAt: number }[] = [];
  const web = await startFixtureWeb(t);
  const clock = new FakeClock();
  const log = new EgressLog({ path: join(scratch(t), 'egress.jsonl'), clock, room: () => undefined });
  t.after(() => log.close());
  const dialer = new Dialer({
    net: web.net,
    clock,
    log,
    paused: () => false,
    dated: (host, date, askedAt) => void dated.push({ host, date, askedAt }),
  });
  const http = new Http({ dialer: () => dialer, clock, ca: web.ca });
  const ask = (url: string, more: Partial<Ask> = {}) =>
    http.ask({
      ...{ url: new URL(url), signal: t.signal, asker: { credentialId: 'fetch' } },
      ...{ totalMs: 30_000, maxBytes: 10_000, ...more },
    });
  return { web, clock, ask, dated };
}

test('http.dated: each answer says what time it is, but one that lay in a cache does not', async (t) => {
  const { web, clock, ask, dated } = await lab(t);
  const date = new Date(clock.now()).toUTCString();
  web.set('/a', { body: page('A', 'words'), headers: { date } });
  web.set('/b', { body: page('B', 'words'), headers: { date, age: '4000' } });
  const askedAt = clock.now();
  await ask(web.url('example.com', '/a'));
  await ask(web.url('example.com', '/b'));
  assert.deepEqual(dated, [{ host: 'example.com', date, askedAt }]);
});

test('http.one_way_out: every request goes over the connection that the guarded dialer made', async (t) => {
  const { web, ask } = await lab(t);
  web.set('/a', { body: page('A', 'words') });
  const got = await ask(web.url('example.com', '/a'));
  assert.equal(got.status, 200);
  assert.deepEqual([web.hits(), web.net.opened.length, strays], [1, 1, []]);
  // A name that is on no list of the test, and so one that only a second way could reach.
  await assert.rejects(ask('https://nowhere.example.net/'));
  assert.deepEqual(strays, []);
  const [sent] = web.asked;
  for (const name of ['cookie', 'authorization', 'referer', 'from'])
    assert.equal(sent?.headers[name], undefined);
});

test('http.host: a site is called by its name alone, as a browser calls it', async (t) => {
  const { web, ask } = await lab(t);
  web.set('/a', { body: page('A', 'words') });
  await ask('https://example.com/a');
  await ask('https://www.example.org/a', { method: 'POST', body: '{}' });
  assert.deepEqual(
    web.asked.map((a) => a.headers.host),
    ['example.com', 'www.example.org'],
  );
});

test('http.quick_site: one that answers before the request has begun is read all the same', async (t) => {
  const { web, ask } = await lab(t);
  // On a thread of its own, because this one is held up in the middle of the request.
  const site = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads');
     const server = require('node:https').createServer(workerData, (_, res) => res.end('quick'));
     server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));`,
    { eval: true, workerData: web.identity },
  );
  t.after(() => site.terminate());
  const [port] = (await once(site, 'message')) as [number];
  web.net.places.set(PUBLIC.a, port);
  const headers = {
    get accept() {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      return 'text/html';
    },
  };
  const got = await ask(web.url('example.com', '/'), { headers });
  assert.equal(got.body.toString(), 'quick');
});

test('http.bounds: a bomb, an unknown packing, a cut and a silent site end alone', async (t) => {
  const { web, clock, ask } = await lab(t);
  web.set('/bomb', { body: gzipSync(Buffer.alloc(5_000_000)), headers: { 'content-encoding': 'gzip' } });
  web.set('/odd', { body: 'x', headers: { 'content-encoding': 'gzip, gzip' } });
  web.set('/cut', { body: 'x'.repeat(5000), stall: 'cut' });
  web.set('/silent', { stall: 'start' });
  const code = (path: string) =>
    ask(web.url('example.com', path)).then(
      () => 'ok',
      (e: { code: string }) => e.code,
    );
  assert.equal(await code('/bomb'), 'unsupported');
  assert.equal(await code('/odd'), 'unsupported');
  assert.equal(await code('/cut'), 'tool_failed');
  const silent = code('/silent');
  while (web.hits('/silent') === 0) await new Promise((r) => setImmediate(r));
  await clock.advance(30_001);
  assert.equal(await silent, 'timeout');
});

// LN-25: a silence (idle) timeout gives up a connection that goes quiet mid-body, reset on every byte, so a large but
// steady download is not cut by a short whole-fetch cap. Here the site sends half the body and then goes silent; with
// a generous whole-fetch cap and a short idle cap, the idle cap is what ends it.
test('http.idle_timeout: a connection that goes silent mid-body ends on the idle cap, not the whole-fetch cap', async (t) => {
  const { web, clock, ask } = await lab(t);
  web.set('/drip', { body: 'x'.repeat(5000), stall: 'middle' });
  const got = ask(web.url('example.com', '/drip'), { totalMs: 10 * 60_000, idleMs: 5_000 }).then(
    () => 'ok',
    (e: { code: string }) => e.code,
  );
  // Let the headers and the first half of the body arrive, which arms and then leaves the idle timer running.
  while (web.hits('/drip') === 0) await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  // The whole-fetch cap (10 min) has far more room; advancing one idle span past the last byte ends it on the idle cap.
  await clock.advance(5_001);
  assert.equal(await got, 'timeout');
});
