import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { faultsIn, macBrowserSystem } from '../../src/browser/chrome/system.ts';
import { chromeLab, noChrome } from '../support/chrome-lab.ts';
import { until } from '../support/engine-start.ts';
import { page } from '../support/fixture-web.ts';
import { hostilePage, hostileWorker, listenForAll } from '../support/hostile-page.ts';

const SITE = 'https://shop.example.com';

test(
  'chrome.proxy_only: no way out of a page goes past the proxy, and without it nothing loads',
  { skip: noChrome },
  async (t) => {
    const x = await chromeLab(t);
    const waiting = await listenForAll(t);
    const { ports } = waiting;
    x.web.set('/', { body: page('Shop', 'Open all day') });
    x.web.set('/hostile', { body: hostilePage(ports) });
    x.web.set('/worker.js', { type: 'text/javascript', body: hostileWorker(ports) });
    x.web.set('/redirect', {
      status: 302,
      headers: { location: `http://127.0.0.1:${ports.redirect}/redirect` },
    });
    const refusedPorts = (): Set<number> => {
      const lines = readFileSync(join(x.folder, 'egress.jsonl'), 'utf8').trim().split('\n');
      const asked = lines.map((l) => JSON.parse(l) as { port: number; decision: string });
      return new Set(asked.filter((a) => a.decision === 'refuse').map((a) => a.port));
    };
    const c = await x.start();
    const tab = await c.profile.newPage();
    await tab.goto(`${SITE}/hostile`);
    // Each that tells its end has ended. One that waits for an answer which never comes stays at work.
    await tab
      .waitForFunction("!Object.values(window.tried).includes('at work')", null, { timeout: 40_000 })
      .catch(() => undefined);
    const tried = await tab.evaluate<Record<string, string>>('window.tried');
    for (const way of ['worker', 'service_worker', 'stun', 'turn', 'candidate', 'webtransport'])
      assert.ok(way in tried, way);
    // The last one leads away from the page.
    await tab.click('#pop');
    await tab.click('#load');
    const isAsked = (n: number): boolean => refusedPorts().has(n);
    await until(
      'the proxy is asked for the last ways',
      () => isAsked(ports.popup) && isAsked(ports.download),
    );
    const pids = (await c.processes()).map((p) => p.pid);
    const { port } = await x.way.issue({ client: 'chrome' });
    assert.deepEqual(faultsIn(await macBrowserSystem.socketsOf(pids), port), []);
    assert.deepEqual(waiting.arrived(), []);

    // The page did try: the proxy was asked for these, and refused each.
    const refused = refusedPorts();
    const byProxy = Object.entries(ports).flatMap(([way, n]) => (refused.has(n) ? [way] : []));
    const ways =
      'img fetch localhost decimal websocket worker service_worker eventsource beacon prefetch preload';
    for (const way of `${ways} redirect iframe form popup download turn`.split(' '))
      assert.ok(byProxy.includes(way), way);
    t.diagnostic(`refused by the proxy: ${byProxy.join(', ')}`);
    t.diagnostic(`how they ended: ${JSON.stringify(tried)}`);

    x.way.stop();
    const before = x.web.hits();
    for (const url of [`${SITE}/?again`, `http://127.0.0.1:${ports.fetch}/`, 'https://news.example.org/'])
      await assert.rejects(tab.goto(url, { timeout: 15_000 }), /net::ERR|Timeout/);
    assert.deepEqual([x.web.hits() - before, waiting.arrived()], [0, []]);

    // What waits there does notice whoever comes.
    await new Promise<void>((done) => {
      connect(ports.fetch, '127.0.0.1')
        .once('close', () => {
          done();
        })
        .resume();
    });
    assert.deepEqual(waiting.arrived(), ['fetch tcp']);
  },
);
