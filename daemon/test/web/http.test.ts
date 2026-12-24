import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { type Ask, Http } from '../../src/web/http.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { scratch } from '../support/fake-network.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { strays } from '../support/no-network.ts';

async function lab(t: TestContext) {
  const web = await startFixtureWeb(t);
  const clock = new FakeClock();
  const log = new EgressLog({ path: join(scratch(t), 'egress.jsonl'), clock, room: () => undefined });
  t.after(() => log.close());
  const dialer = new Dialer({ net: web.net, clock, log, paused: () => false });
  const http = new Http({ dialer: () => dialer, clock, ca: web.ca });
  const ask = (url: string, more: Partial<Ask> = {}) =>
    http.ask({
      ...{ url: new URL(url), signal: t.signal, asker: { credentialId: 'fetch' } },
      ...{ totalMs: 30_000, maxBytes: 10_000, ...more },
    });
  return { web, clock, ask };
}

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
